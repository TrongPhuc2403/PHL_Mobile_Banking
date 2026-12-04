import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool, withTransaction } from '../config/db';
import { AppError } from '../utils/errors';
import { authorizeTransaction, assertReplayOwner } from './transactionAuthorization';
import {
  accountTypeDisplay,
  createNotificationInTx,
  formatVndText,
  getCustomerOwnerName,
} from './notificationService';
import { createReceiptInTx, dispatchReceiptEmailAsync } from './receiptService';

export type UtilityServiceType =
  | 'ELECTRIC'
  | 'WATER'
  | 'TOPUP'
  | 'FLIGHT'
  | 'CINEMA'
  | 'HOTEL'
  | 'ECOMMERCE';

export type BillServiceType = 'ELECTRIC' | 'WATER' | 'ECOMMERCE';

interface BillDefaultConfig {
  serviceType: BillServiceType;
  label: string;
  supplier: string;
  billCode: string;
  amount: number;
}

const BILL_DEFAULTS: Record<BillServiceType, BillDefaultConfig> = {
  ELECTRIC: {
    serviceType: 'ELECTRIC',
    label: 'Tiền điện',
    supplier: 'EVN HCMC',
    billCode: 'PE0700123456',
    amount: 685000,
  },
  WATER: {
    serviceType: 'WATER',
    label: 'SaWaCo',
    supplier: 'SAWACO',
    billCode: 'WA0700987654',
    amount: 142000,
  },
  ECOMMERCE: {
    serviceType: 'ECOMMERCE',
    label: 'Thương mại điện tử',
    supplier: 'ShopeePay',
    billCode: 'ECO-20261123-8899',
    amount: 459000,
  },
};

function isBillService(serviceType: UtilityServiceType): serviceType is BillServiceType {
  return serviceType === 'ELECTRIC' || serviceType === 'WATER' || serviceType === 'ECOMMERCE';
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

interface UtilityOrderRow extends RowDataPacket {
  id: number;
  customerId: number;
  serviceType: UtilityServiceType;
  billCode: string | null;
  supplier: string | null;
  amount: number;
  orderStatus: string;
  ticketData: unknown;
}

interface BankAccountRow extends RowDataPacket {
  id: number;
  customerId: number;
  accountNumber: string;
  accountType: string;
  currentBalance: number;
  availableBalance: number;
  status: string;
}

export function lookupUtilityCatalog(serviceType: UtilityServiceType, billCode?: string) {
  const catalogs: Record<UtilityServiceType, unknown> = {
    ELECTRIC: {
      supplier: 'EVN HCMC',
      billCode: billCode || 'PE0700123456',
      customerName: 'TRAN HUU LONG',
      period: '11/2026',
      amount: 685000,
    },
    WATER: {
      supplier: 'SAWACO - Cấp nước Nhà Bè',
      billCode: billCode || 'WA0700987654',
      customerName: 'TRAN HUU LONG',
      period: '11/2026',
      amount: 142000,
    },
    TOPUP: {
      suppliers: ['Viettel', 'Mobifone', 'Vinaphone'],
      denominations: [50000, 100000, 200000, 500000],
    },
    FLIGHT: {
      routes: [
        { code: 'VN240', from: 'SGN', to: 'HAN', airline: 'Vietnam Airlines', price: 1850000 },
        { code: 'VJ132', from: 'SGN', to: 'DAD', airline: 'Vietjet Air', price: 980000 },
      ],
    },
    CINEMA: {
      movies: [
        {
          code: 'MOV01',
          title: 'Đất Rừng Phương Nam',
          cinema: 'CGV Crescent Mall Q7',
          price: 110000,
        },
        {
          code: 'MOV02',
          title: 'Interstellar IMAX',
          cinema: 'Lotte Cinema Nam Sài Gòn',
          price: 145000,
        },
      ],
    },
    HOTEL: {
      hotels: [
        { code: 'HT01', name: 'Oakwood Residence Saigon Q7', nights: 1, price: 2450000 },
        { code: 'HT02', name: 'Liberty Central Saigon Riverside', nights: 1, price: 2900000 },
      ],
    },
    ECOMMERCE: {
      merchants: ['ShopeePay', 'Tiki', 'Lazada'],
      sampleOrderCode: billCode || 'ECO-20261123-8899',
      amount: 459000,
    },
  };

  return catalogs[serviceType];
}

export async function payUtilityOrder(params: {
  userId: number;
  customerId: number;
  fromAccountNumber: string;
  serviceType: UtilityServiceType;
  supplier: string;
  billCode?: string;
  amount: number;
  ticketData?: Record<string, unknown>;
  cardId?: number;
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền thanh toán phải lớn hơn 0');
  }

  const [existingTx] = await pool.query<RowDataPacket[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existingTx[0]) {
    await assertReplayOwner(
      existingTx[0],
      params.customerId,
      params.fromAccountNumber,
      params.amount,
    );
    return { idempotentReplay: true, transaction: existingTx[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: 'UTILITY' },
    params.otpCode,
    params.ekycToken,
  );
  try {
    const result = await withTransaction(async (conn) => {
      const [accRows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.fromAccountNumber, params.customerId],
      );
      const acc = accRows[0];
      if (!acc || (acc.accountType !== 'CHECKING' && acc.accountType !== 'SAVINGS') || acc.status !== 'ACTIVE') {
        throw new AppError(
          400,
          'INVALID_ACCOUNT',
          'Tài khoản nguồn không hợp lệ hoặc đang khóa (chỉ hỗ trợ TK Thanh toán / Tiết kiệm)',
        );
      }
      if (acc.availableBalance < params.amount) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ');
      }

      if (params.cardId) {
        const [cardRows] = await conn.query<RowDataPacket[]>(
          'SELECT id, bankAccountId, cardNumber, cardNetwork, status FROM VirtualCard WHERE id = ? AND customerId = ? LIMIT 1',
          [params.cardId, params.customerId],
        );
        const card = cardRows[0];
        if (!card) {
          throw new AppError(404, 'CARD_NOT_FOUND', 'Không tìm thấy thẻ phi vật lý đã chọn.');
        }
        if (card.status !== 'ACTIVE') {
          throw new AppError(403, 'CARD_LOCKED', 'Thẻ phi vật lý đang bị khóa. Vui lòng mở khóa thẻ trước.');
        }
        if (Number(card.bankAccountId) !== Number(acc.id)) {
          throw new AppError(400, 'CARD_ACCOUNT_MISMATCH', 'Thẻ không liên kết với tài khoản nguồn đã chọn.');
        }
      }

      const traceId = `TRC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`;
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 0, ?, 'UTILITY_PAYMENT', 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          acc.id,
          params.serviceType,
          params.supplier.toUpperCase(),
          params.amount,
          `Thanh toán ${params.serviceType} - ${params.supplier}${params.billCode ? ` (${params.billCode})` : ''}`,
        ],
      );

      const txId = txInsert.insertId;
      const after = acc.availableBalance - params.amount;

      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [acc.currentBalance - params.amount, after, acc.id],
      );

      await conn.query(
        `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW())`,
        [txId, acc.id, -params.amount, acc.availableBalance, after],
      );

      let orderId: number;
      let remainingAmount: number | null = null;

      if (isBillService(params.serviceType)) {
        const billDefault = BILL_DEFAULTS[params.serviceType];
        const [pendingRows] = await conn.query<UtilityOrderRow[]>(
          `SELECT * FROM UtilityOrder
           WHERE customerId = ? AND serviceType = ? AND orderStatus = 'PENDING'
           ORDER BY id DESC LIMIT 1 FOR UPDATE`,
          [params.customerId, params.serviceType],
        );
        const pendingOrder = pendingRows[0];

        if (pendingOrder) {
          const currentDue = Number(pendingOrder.amount);
          if (currentDue <= 0) {
            throw new AppError(400, 'BILL_ALREADY_PAID', 'Hóa đơn này đã được thanh toán');
          }
          if (params.amount > currentDue) {
            throw new AppError(
              400,
              'INVALID_AMOUNT',
              'Số tiền thanh toán vượt quá số tiền hóa đơn cần trả',
            );
          }
          remainingAmount = currentDue - params.amount;
          const nextStatus = remainingAmount === 0 ? 'PAID' : 'PENDING';
          const mergedTicket = {
            ...parseJsonObject(pendingOrder.ticketData),
            ...(params.ticketData || {}),
            paidAmount: params.amount,
            remainingAmount,
            linkedTraceId: traceId,
          };
          await conn.query(
            `UPDATE UtilityOrder
             SET amount = ?, orderStatus = ?, billCode = COALESCE(?, billCode), supplier = ?, ticketData = ?
             WHERE id = ?`,
            [
              remainingAmount,
              nextStatus,
              params.billCode || null,
              params.supplier,
              JSON.stringify(mergedTicket),
              pendingOrder.id,
            ],
          );
          orderId = pendingOrder.id;
        } else {
          const [paidRows] = await conn.query<RowDataPacket[]>(
            `SELECT id FROM UtilityOrder
             WHERE customerId = ? AND serviceType = ? AND orderStatus = 'PAID'
             LIMIT 1 FOR UPDATE`,
            [params.customerId, params.serviceType],
          );
          if (paidRows[0]) {
            throw new AppError(400, 'BILL_ALREADY_PAID', 'Hóa đơn này đã được thanh toán');
          }
          if (params.amount > billDefault.amount) {
            throw new AppError(
              400,
              'INVALID_AMOUNT',
              'Số tiền thanh toán vượt quá số tiền hóa đơn cần trả',
            );
          }
          remainingAmount = billDefault.amount - params.amount;
          const nextStatus = remainingAmount === 0 ? 'PAID' : 'PENDING';
          const [orderInsert] = await conn.query<ResultSetHeader>(
            `INSERT INTO UtilityOrder
             (customerId, serviceType, billCode, supplier, amount, holdExpiresAt, orderStatus, ticketData)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
            [
              params.customerId,
              params.serviceType,
              params.billCode || billDefault.billCode,
              params.supplier,
              remainingAmount,
              nextStatus,
              JSON.stringify({
                ...(params.ticketData || {}),
                paidAmount: params.amount,
                remainingAmount,
                linkedTraceId: traceId,
              }),
            ],
          );
          orderId = orderInsert.insertId;
        }
      } else {
        const [orderInsert] = await conn.query<ResultSetHeader>(
          `INSERT INTO UtilityOrder
           (customerId, serviceType, billCode, supplier, amount, holdExpiresAt, orderStatus, ticketData)
           VALUES (?, ?, ?, ?, ?, NULL, 'PAID', ?)`,
          [
            params.customerId,
            params.serviceType,
            params.billCode || traceId,
            params.supplier,
            params.amount,
            JSON.stringify({ ...(params.ticketData || {}), linkedTraceId: traceId }),
          ],
        );
        orderId = orderInsert.insertId;
      }

      const ownerName = await getCustomerOwnerName(conn, params.customerId);
      await createNotificationInTx(conn, {
        customerId: params.customerId,
        bankAccountId: acc.id,
        transactionId: txId,
        accountNumber: acc.accountNumber,
        accountType: acc.accountType,
        ownerName,
        category: 'UTILITY',
        direction: 'DEBIT',
        amount: params.amount,
        balanceBefore: acc.availableBalance,
        balanceAfter: after,
        traceId,
        title: `${accountTypeDisplay(acc.accountType)} -${formatVndText(params.amount)}`,
        message: `${accountTypeDisplay(acc.accountType)} ${acc.accountNumber} (${ownerName}) thanh toán ${params.serviceType} (${params.supplier}) số tiền ${formatVndText(params.amount)}. Số dư mới: ${formatVndText(after)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: 'UTILITY_PAYMENT',
          serviceType: params.serviceType,
          supplier: params.supplier,
          billCode: params.billCode || traceId,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: 'UTILITY_PAYMENT',
        title: `Thanh toán ${params.serviceType} (${params.supplier})`,
        amount: params.amount,
        fee: 0,
        fromAccountNumber: acc.accountNumber,
        toAccountNumber: params.billCode || null,
        counterpartyName: params.supplier,
        content: `Thanh toán ${params.serviceType} ${params.billCode || ''}`.trim(),
        metadata: {
          serviceType: params.serviceType,
          supplier: params.supplier,
          billCode: params.billCode || traceId,
        },
      });

      const [createdTx] = await conn.query<RowDataPacket[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );

      return {
        receiptId: receipt.receiptId,
        payload: {
          idempotentReplay: false,
          orderId,
          remainingAmount,
          transaction: createdTx[0],
        },
      };
    });
    authorization.complete();
    dispatchReceiptEmailAsync(result.receiptId);
    return result.payload;
  } catch (error) {
    authorization.release();
    throw error;
  }
}

export async function listCustomerUtilityOrders(customerId: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT * FROM UtilityOrder WHERE customerId = ? ORDER BY id DESC LIMIT 50',
    [customerId],
  );
  return rows;
}

export async function getCustomerUtilityBills(customerId: number) {
  const billTypes: BillServiceType[] = ['ELECTRIC', 'WATER', 'ECOMMERCE'];
  const [rows] = await pool.query<UtilityOrderRow[]>(
    `SELECT id, customerId, serviceType, billCode, supplier, amount, orderStatus, ticketData
     FROM UtilityOrder
     WHERE customerId = ? AND serviceType IN ('ELECTRIC', 'WATER', 'ECOMMERCE')
     ORDER BY id DESC`,
    [customerId],
  );

  return billTypes.map((serviceType) => {
    const def = BILL_DEFAULTS[serviceType];
    const pending = rows.find((r) => r.serviceType === serviceType && r.orderStatus === 'PENDING');
    if (pending) {
      return {
        serviceType,
        label: def.label,
        supplier: pending.supplier || def.supplier,
        billCode: pending.billCode || def.billCode,
        amount: Math.max(0, Number(pending.amount)),
        status: Number(pending.amount) === 0 ? 'PAID' : 'PENDING',
      };
    }

    const paid = rows.find((r) => r.serviceType === serviceType && r.orderStatus === 'PAID');
    if (paid) {
      return {
        serviceType,
        label: def.label,
        supplier: paid.supplier || def.supplier,
        billCode: paid.billCode || def.billCode,
        amount: 0,
        status: 'PAID',
      };
    }

    return {
      serviceType,
      label: def.label,
      supplier: def.supplier,
      billCode: def.billCode,
      amount: def.amount,
      status: 'PENDING',
    };
  });
}

export async function lookupUtilityBill(
  customerId: number,
  serviceType: UtilityServiceType,
  billCode: string,
) {
  const normalizedCode = billCode.trim().toUpperCase();
  const [customerRows] = await pool.query<RowDataPacket[]>(
    'SELECT fullName, address FROM CustomerProfile WHERE id = ? LIMIT 1',
    [customerId],
  );
  const customerName = String(customerRows[0]?.fullName || 'QUÝ KHÁCH HÀNG');
  const customerAddress = String(
    customerRows[0]?.address || '19 Nguyễn Hữu Thọ, P. Tân Phong, Q.7, TP.HCM',
  );

  const [paidRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, amount, supplier, ticketData
     FROM UtilityOrder
     WHERE customerId = ? AND serviceType = ? AND UPPER(billCode) = ? AND orderStatus = 'PAID'
     ORDER BY id DESC LIMIT 1`,
    [customerId, serviceType, normalizedCode],
  );
  const paidOrder = paidRows[0];
  const isPaid = Boolean(paidOrder);
  const paidMeta = paidOrder ? parseJsonObject(paidOrder.ticketData) : {};
  const paidAt = typeof paidMeta.paidAt === 'string' ? paidMeta.paidAt : null;

  // Deterministic realistic amount based on billCode hash when not a default code
  const hashNum = normalizedCode.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 31, 0);

  if (serviceType === 'ELECTRIC') {
    const isDefault = normalizedCode === BILL_DEFAULTS.ELECTRIC.billCode;
    const kwhUsed = isDefault ? 245 : 120 + (hashNum % 260);
    const oldIndex = 4120 + (hashNum % 500);
    const amount = isPaid
      ? Number(paidOrder.amount)
      : isDefault
        ? BILL_DEFAULTS.ELECTRIC.amount
        : kwhUsed * 2850;
    return {
      serviceType,
      supplier: 'EVN HCMC',
      billCode: normalizedCode,
      customerName,
      address: customerAddress,
      period: '11/2026',
      oldIndex,
      newIndex: oldIndex + kwhUsed,
      usageLabel: `${kwhUsed} kWh`,
      dueDate: '10/12/2026',
      amount: isPaid ? 0 : amount,
      originalAmount: amount,
      status: isPaid ? 'PAID' : 'UNPAID',
      paidAt,
    };
  }

  if (serviceType === 'WATER') {
    const isDefault = normalizedCode === BILL_DEFAULTS.WATER.billCode;
    const cubicMeters = isDefault ? 16 : 8 + (hashNum % 22);
    const oldIndex = 1280 + (hashNum % 200);
    const amount = isPaid
      ? Number(paidOrder.amount)
      : isDefault
        ? BILL_DEFAULTS.WATER.amount
        : cubicMeters * 9200;
    return {
      serviceType,
      supplier: 'SAWACO - Cấp nước Nhà Bè',
      billCode: normalizedCode,
      customerName,
      address: customerAddress,
      period: '11/2026',
      oldIndex,
      newIndex: oldIndex + cubicMeters,
      usageLabel: `${cubicMeters} m³`,
      dueDate: '12/12/2026',
      amount: isPaid ? 0 : amount,
      originalAmount: amount,
      status: isPaid ? 'PAID' : 'UNPAID',
      paidAt,
    };
  }

  if (serviceType === 'ECOMMERCE') {
    const isDefault = normalizedCode === BILL_DEFAULTS.ECOMMERCE.billCode;
    const amount = isPaid
      ? Number(paidOrder.amount)
      : isDefault
        ? BILL_DEFAULTS.ECOMMERCE.amount
        : 150000 + (hashNum % 900) * 1000;
    return {
      serviceType,
      supplier: 'ShopeePay',
      billCode: normalizedCode,
      customerName,
      address: customerAddress,
      merchantName: 'Shopee Mall · PHL Partner',
      orderTitle: `Đơn hàng ShopeePay #${normalizedCode}`,
      itemsCount: 1 + (hashNum % 4),
      dueDate: 'Thanh toán ngay',
      amount: isPaid ? 0 : amount,
      originalAmount: amount,
      status: isPaid ? 'PAID' : 'UNPAID',
      paidAt,
    };
  }

  return {
    serviceType,
    billCode: normalizedCode,
    customerName,
    status: isPaid ? 'PAID' : 'UNPAID',
    amount: isPaid ? 0 : 200000,
    originalAmount: 200000,
  };
}
