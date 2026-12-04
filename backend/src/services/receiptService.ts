import crypto from 'crypto';
import { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db';
import { AppError } from '../utils/errors';
import { sendReceiptEmail } from './emailService';

export interface CreateReceiptParams {
  transactionId: number;
  customerId: number;
  traceId: string;
  category: string;
  title: string;
  amount: number;
  fee?: number;
  fromAccountNumber?: string | null;
  toAccountNumber?: string | null;
  counterpartyName?: string | null;
  content?: string | null;
  metadata?: Record<string, unknown> | null;
}

interface ReceiptRow extends RowDataPacket {
  id: number;
  receiptCode: string;
  transactionId: number;
  customerId: number;
  traceId: string;
  category: string;
  title: string;
  amount: number;
  fee: number;
  totalAmount: number;
  fromAccountNumber: string | null;
  toAccountNumber: string | null;
  counterpartyName: string | null;
  content: string | null;
  metadata: unknown;
  emailedTo: string | null;
  emailStatus: string;
  emailedAt: string | null;
  createdAt: string;
  customerName?: string;
  customerEmail?: string | null;
}

function generateReceiptCode(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RCP-${y}${m}${day}-${suffix}`;
}

export async function createReceiptInTx(
  conn: PoolConnection,
  params: CreateReceiptParams,
): Promise<{ receiptId: number; receiptCode: string }> {
  const [existing] = await conn.query<RowDataPacket[]>(
    'SELECT id, receiptCode FROM ElectronicReceipt WHERE transactionId = ? LIMIT 1',
    [params.transactionId],
  );
  if (existing[0]) {
    return {
      receiptId: Number(existing[0].id),
      receiptCode: String(existing[0].receiptCode),
    };
  }

  const receiptCode = generateReceiptCode();
  const fee = Math.max(0, Number(params.fee ?? 0));
  const totalAmount = Number(params.amount) + fee;
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT INTO ElectronicReceipt
     (receiptCode, transactionId, customerId, traceId, category, title, amount, fee, totalAmount,
      fromAccountNumber, toAccountNumber, counterpartyName, content, metadata, emailStatus, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NOW())`,
    [
      receiptCode,
      params.transactionId,
      params.customerId,
      params.traceId,
      params.category,
      params.title,
      params.amount,
      fee,
      totalAmount,
      params.fromAccountNumber || null,
      params.toAccountNumber || null,
      params.counterpartyName || null,
      params.content || null,
      params.metadata ? JSON.stringify(params.metadata) : null,
    ],
  );

  return { receiptId: result.insertId, receiptCode };
}

export async function dispatchReceiptEmail(receiptId: number) {
  const [rows] = await pool.query<ReceiptRow[]>(
    `SELECT r.*, cp.fullName AS customerName, cp.email AS customerEmail
     FROM ElectronicReceipt r
     JOIN CustomerProfile cp ON cp.id = r.customerId
     WHERE r.id = ? LIMIT 1`,
    [receiptId],
  );
  const receipt = rows[0];
  if (!receipt) return null;

  const targetEmail = receipt.customerEmail?.trim();
  if (!targetEmail) {
    await pool.query(
      `UPDATE ElectronicReceipt SET emailStatus = 'NO_EMAIL' WHERE id = ?`,
      [receiptId],
    );
    return { emailStatus: 'NO_EMAIL', emailedTo: null };
  }

  const result = await sendReceiptEmail({
    to: targetEmail,
    customerName: receipt.customerName || 'Quý khách',
    receiptCode: receipt.receiptCode,
    traceId: receipt.traceId,
    title: receipt.title,
    category: receipt.category,
    amount: Number(receipt.amount),
    fee: Number(receipt.fee),
    totalAmount: Number(receipt.totalAmount),
    fromAccountNumber: receipt.fromAccountNumber,
    toAccountNumber: receipt.toAccountNumber,
    counterpartyName: receipt.counterpartyName,
    content: receipt.content,
    createdAt: String(receipt.createdAt),
  });

  await pool.query(
    `UPDATE ElectronicReceipt
     SET emailedTo = ?, emailStatus = ?, emailedAt = IF(? = 'SENT', NOW(), emailedAt)
     WHERE id = ?`,
    [targetEmail, result.status, result.status, receiptId],
  );

  return {
    emailStatus: result.status,
    emailedTo: targetEmail,
    error: result.error,
  };
}

export function dispatchReceiptEmailAsync(receiptId: number): void {
  setImmediate(() => {
    dispatchReceiptEmail(receiptId).catch((err) => {
      console.error('[ReceiptEmailAsync] error:', err);
    });
  });
}

function transactionTypeTitle(type: string): string {
  switch (type) {
    case 'INTERNAL_TRANSFER':
      return 'Chuyển tiền nội bộ PHL';
    case 'INTERBANK_TRANSFER':
      return 'Chuyển tiền liên ngân hàng';
    case 'DEPOSIT':
      return 'Nạp tiền vào tài khoản';
    case 'WITHDRAW':
      return 'Rút tiền khỏi tài khoản';
    case 'GATEWAY_PAYMENT':
      return 'Thanh toán qua cổng thanh toán';
    case 'MORTGAGE_REPAYMENT':
      return 'Thanh toán trả nợ vay thế chấp';
    case 'UTILITY_PAYMENT':
      return 'Thanh toán hóa đơn & Tiện ích';
    default:
      return type || 'Giao dịch tài chính';
  }
}

export async function getReceiptByTraceId(customerId: number, traceId: string) {
  const [rows] = await pool.query<ReceiptRow[]>(
    `SELECT r.*, t.type, t.status AS transactionStatus, t.toBankCode
     FROM ElectronicReceipt r
     JOIN Transaction t ON t.id = r.transactionId
     WHERE r.traceId = ? AND r.customerId = ?
     LIMIT 1`,
    [traceId, customerId],
  );
  if (rows[0]) {
    return rows[0];
  }

  // Fallback for legacy transactions created before ElectronicReceipt existed: backfill once.
  const [txRows] = await pool.query<RowDataPacket[]>(
    `SELECT t.*,
            fa.accountNumber AS fromAccountNumber, fa.customerId AS fromCustomerId,
            ta.accountNumber AS toAccountNumber, ta.customerId AS toCustomerId
     FROM Transaction t
     LEFT JOIN BankAccount fa ON fa.id = t.fromAccId
     LEFT JOIN BankAccount ta ON ta.id = t.toAccId
     WHERE t.traceId = ? AND (fa.customerId = ? OR ta.customerId = ?)
     LIMIT 1`,
    [traceId, customerId, customerId],
  );
  const tx = txRows[0];
  if (!tx) {
    throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Không tìm thấy biên lai giao dịch');
  }

  const receiptCode = `RCP-${String(tx.traceId).replace(/^TRC-/, '')}`;
  const amount = Number(tx.amount);
  const fee = Number(tx.fee ?? 0);
  await pool.query(
    `INSERT IGNORE INTO ElectronicReceipt
     (receiptCode, transactionId, customerId, traceId, category, title, amount, fee, totalAmount,
      fromAccountNumber, toAccountNumber, counterpartyName, content, emailStatus, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
    [
      receiptCode,
      tx.id,
      customerId,
      tx.traceId,
      tx.type,
      transactionTypeTitle(String(tx.type)),
      amount,
      fee,
      amount + fee,
      tx.fromAccountNumber || null,
      tx.toAccountNumber || null,
      tx.toAccName || null,
      tx.content || null,
      tx.createdAt,
    ],
  );

  const [reloaded] = await pool.query<ReceiptRow[]>(
    `SELECT r.*, t.type, t.status AS transactionStatus, t.toBankCode
     FROM ElectronicReceipt r
     JOIN Transaction t ON t.id = r.transactionId
     WHERE r.traceId = ? AND r.customerId = ?
     LIMIT 1`,
    [traceId, customerId],
  );
  return reloaded[0];
}

export async function listCustomerReceipts(
  customerId: number,
  options: { q?: string; category?: string; limit?: number; offset?: number } = {},
) {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const conditions: string[] = ['r.customerId = ?'];
  const params: unknown[] = [customerId];

  if (options.category && options.category !== 'ALL') {
    conditions.push('r.category = ?');
    params.push(options.category);
  }
  if (options.q && options.q.trim()) {
    const like = `%${options.q.trim()}%`;
    conditions.push(
      '(r.receiptCode LIKE ? OR r.traceId LIKE ? OR r.counterpartyName LIKE ? OR r.content LIKE ? OR r.title LIKE ?)',
    );
    params.push(like, like, like, like, like);
  }

  params.push(limit, offset);
  const [rows] = await pool.query<ReceiptRow[]>(
    `SELECT r.*, t.type, t.status AS transactionStatus
     FROM ElectronicReceipt r
     JOIN Transaction t ON t.id = r.transactionId
     WHERE ${conditions.join(' AND ')}
     ORDER BY r.createdAt DESC, r.id DESC
     LIMIT ? OFFSET ?`,
    params,
  );

  return {
    data: rows,
    limit,
    offset,
    hasMore: rows.length === limit,
  };
}

export async function resendReceiptEmail(customerId: number, traceId: string) {
  const receipt = await getReceiptByTraceId(customerId, traceId);
  if (!receipt) {
    throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Không tìm thấy biên lai giao dịch');
  }
  const emailResult = await dispatchReceiptEmail(receipt.id);
  return {
    receiptCode: receipt.receiptCode,
    traceId: receipt.traceId,
    ...emailResult,
  };
}
