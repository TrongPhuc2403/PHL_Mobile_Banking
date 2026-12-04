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

      const [createdTx] = await conn.query<RowDataPacket[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );

      return {
        idempotentReplay: false,
        orderId,
        remainingAmount,
        transaction: createdTx[0],
      };
    });
    authorization.complete();
    return result;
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
