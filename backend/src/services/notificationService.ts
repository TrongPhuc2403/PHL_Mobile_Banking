import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db';

let tableEnsured = false;

export async function ensureNotificationTable(): Promise<void> {
  if (tableEnsured) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS \`Notification\` (
        \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        \`customerId\` BIGINT NOT NULL,
        \`bankAccountId\` BIGINT NULL,
        \`transactionId\` BIGINT NULL,
        \`accountNumber\` VARCHAR(30) NULL,
        \`accountType\` VARCHAR(20) NULL,
        \`ownerName\` VARCHAR(150) NOT NULL,
        \`category\` VARCHAR(30) NOT NULL DEFAULT 'BALANCE',
        \`direction\` VARCHAR(20) NULL,
        \`amount\` BIGINT NULL,
        \`balanceBefore\` BIGINT NULL,
        \`balanceAfter\` BIGINT NULL,
        \`traceId\` VARCHAR(40) NULL,
        \`title\` VARCHAR(200) NOT NULL,
        \`message\` TEXT NOT NULL,
        \`metadata\` JSON NULL,
        \`isRead\` BOOLEAN NOT NULL DEFAULT FALSE,
        \`createdAt\` DATETIME NOT NULL,
        INDEX idx_notification_customer_created (\`customerId\`, \`createdAt\`)
      ) ENGINE=InnoDB
    `);
    tableEnsured = true;
  } catch (err) {
    // Do not crash mocked unit tests where pool.query doesn't handle DDL.
    console.warn('[Notification] ensureNotificationTable skipped:', (err as Error).message);
  }
}

export function formatVndText(amount: number): string {
  return new Intl.NumberFormat('vi-VN').format(Math.abs(amount)) + ' VNĐ';
}

export function accountTypeDisplay(accountType: string): string {
  if (accountType === 'SAVINGS') return 'TK Tiết kiệm';
  if (accountType === 'MORTGAGE') return 'TK Vay thế chấp';
  return 'TK Thanh toán';
}

export async function getCustomerOwnerName(
  conn: PoolConnection,
  customerId: number,
): Promise<string> {
  try {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT fullName FROM CustomerProfile WHERE id = ? LIMIT 1',
      [customerId],
    );
    return rows[0]?.fullName ? String(rows[0].fullName) : `Khách hàng #${customerId}`;
  } catch {
    return `Khách hàng #${customerId}`;
  }
}

export interface CreateNotificationParams {
  customerId: number;
  bankAccountId?: number | null;
  transactionId?: number | null;
  accountNumber?: string | null;
  accountType?: string | null;
  ownerName: string;
  category: 'BALANCE' | 'SAVINGS' | 'MORTGAGE' | 'UTILITY' | 'INTEREST_RATE';
  direction?: 'DEBIT' | 'CREDIT' | null;
  amount?: number | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  traceId?: string | null;
  title: string;
  message: string;
  metadata?: Record<string, unknown> | null;
}

export async function createNotificationInTx(
  conn: PoolConnection,
  params: CreateNotificationParams,
): Promise<void> {
  await ensureNotificationTable();
  await conn.query(
    `INSERT INTO Notification
     (customerId, bankAccountId, transactionId, accountNumber, accountType, ownerName,
      category, direction, amount, balanceBefore, balanceAfter, traceId, title, message, metadata, isRead, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, NOW())`,
    [
      params.customerId,
      params.bankAccountId ?? null,
      params.transactionId ?? null,
      params.accountNumber ?? null,
      params.accountType ?? null,
      params.ownerName,
      params.category,
      params.direction ?? null,
      params.amount ?? null,
      params.balanceBefore ?? null,
      params.balanceAfter ?? null,
      params.traceId ?? null,
      params.title,
      params.message,
      params.metadata ? JSON.stringify(params.metadata) : null,
    ],
  );
}

export async function listCustomerNotifications(customerId: number, limit = 50) {
  await ensureNotificationTable();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, customerId, bankAccountId, transactionId, accountNumber, accountType, ownerName,
            category, direction, amount, balanceBefore, balanceAfter, traceId,
            title, message, metadata, isRead, createdAt
     FROM Notification
     WHERE customerId = ?
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
    [customerId, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map((row) => ({
    ...row,
    isRead: Boolean(row.isRead),
  }));
}

export async function markNotificationRead(customerId: number, notificationId: number) {
  await ensureNotificationTable();
  await pool.query(
    'UPDATE Notification SET isRead = TRUE WHERE id = ? AND customerId = ?',
    [notificationId, customerId],
  );
  return { id: notificationId, isRead: true };
}
