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
import {
  createReceiptInTx,
  dispatchReceiptEmailAsync,
  getReceiptByTraceId,
} from './receiptService';
import { ensureNextRepaymentSchedule } from './mortgageScheduleHelper';

interface BankAccountRow extends RowDataPacket {
  id: number;
  customerId: number;
  accountNumber: string;
  accountType: string;
  currentBalance: number;
  availableBalance: number;
  status: string;
}

interface TransactionRow extends RowDataPacket {
  id: number;
  traceId: string;
  idempotencyKey: string;
  fromAccId: number | null;
  toAccId: number | null;
  toBankCode: string | null;
  toAccName: string | null;
  amount: number;
  fee: number;
  content: string | null;
  type: string;
  status: string;
  createdAt: Date;
}

function buildTraceId(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomInt(100000, 999999);
  return `TRC-${datePart}-${randPart}`;
}

function isTransactableDepositAccount(accountType: string): boolean {
  return accountType === 'CHECKING' || accountType === 'SAVINGS';
}

function accountTypeLabel(accountType: string): string {
  if (accountType === 'SAVINGS') return 'tài khoản tiết kiệm';
  if (accountType === 'MORTGAGE') return 'tài khoản vay thế chấp';
  return 'tài khoản thanh toán';
}

export async function internalTransfer(params: {
  userId: number;
  customerId: number;
  fromAccountNumber: string;
  toAccountNumber: string;
  amount: number;
  content: string;
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền giao dịch phải lớn hơn 0');
  }
  if (params.fromAccountNumber === params.toAccountNumber) {
    throw new AppError(400, 'SAME_ACCOUNT', 'Tài khoản nguồn và tài khoản đích phải khác nhau');
  }

  // 1. Kiểm tra Idempotency trước khi xác thực OTP để tránh lỗi nếu client retry
  const [existing] = await pool.query<TransactionRow[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existing[0]) {
    await assertReplayOwner(
      existing[0],
      params.customerId,
      params.fromAccountNumber,
      params.amount,
    );
    return { idempotentReplay: true, transaction: existing[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: 'INTERNAL' },
    params.otpCode,
    params.ekycToken,
  );
  try {
    // 4. Hạch toán hai phía trong một DB Transaction (ACID)
    const txRecord = await withTransaction(async (conn) => {
      const [fromRows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.fromAccountNumber, params.customerId],
      );
      const fromAcc = fromRows[0];
      if (!fromAcc) {
        throw new AppError(404, 'SOURCE_ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản nguồn');
      }
      if (!isTransactableDepositAccount(fromAcc.accountType)) {
        throw new AppError(
          400,
          'INVALID_ACCOUNT_TYPE',
          'Chỉ tài khoản thanh toán hoặc tiết kiệm mới được chuyển tiền',
        );
      }
      if (fromAcc.status !== 'ACTIVE') {
        throw new AppError(403, 'ACCOUNT_BLOCKED', 'Tài khoản nguồn đang bị khóa');
      }
      if (fromAcc.availableBalance < params.amount) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ');
      }

      const [toRows] = await conn.query<BankAccountRow[]>(
        `SELECT ba.*, cp.fullName AS ownerName
       FROM BankAccount ba
       JOIN CustomerProfile cp ON cp.id = ba.customerId
       WHERE ba.accountNumber = ? FOR UPDATE`,
        [params.toAccountNumber],
      );
      const toAcc = toRows[0] as (BankAccountRow & { ownerName: string }) | undefined;
      if (!toAcc || toAcc.status !== 'ACTIVE') {
        throw new AppError(
          404,
          'DEST_ACCOUNT_NOT_FOUND',
          'Tài khoản thụ hưởng không tồn tại hoặc đang khóa',
        );
      }
      if (!isTransactableDepositAccount(toAcc.accountType)) {
        throw new AppError(
          400,
          'INVALID_DEST_ACCOUNT_TYPE',
          'Không thể chuyển khoản trực tiếp vào tài khoản vay thế chấp; vui lòng dùng chức năng thanh toán khoản vay',
        );
      }

      const traceId = buildTraceId();
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, ?, 'PHL', ?, ?, 0, ?, 'INTERNAL_TRANSFER', 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          fromAcc.id,
          toAcc.id,
          toAcc.ownerName.toUpperCase(),
          params.amount,
          params.content,
        ],
      );

      const txId = txInsert.insertId;
      const fromAfter = fromAcc.availableBalance - params.amount;
      const toAfter = toAcc.availableBalance + params.amount;

      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [fromAcc.currentBalance - params.amount, fromAfter, fromAcc.id],
      );
      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [toAcc.currentBalance + params.amount, toAfter, toAcc.id],
      );

      if (toAcc.accountType === 'SAVINGS') {
        await conn.query(
          'UPDATE SavingsAccount SET depositDate = COALESCE(depositDate, CURDATE()) WHERE bankAccountId = ?',
          [toAcc.id],
        );
      }

      await conn.query(
        `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW()), (?, ?, ?, ?, ?, 'CREDIT', NOW())`,
        [
          txId,
          fromAcc.id,
          -params.amount,
          fromAcc.availableBalance,
          fromAfter,
          txId,
          toAcc.id,
          params.amount,
          toAcc.availableBalance,
          toAfter,
        ],
      );

      const fromOwnerName = await getCustomerOwnerName(conn, fromAcc.customerId);
      const toOwnerName = toAcc.ownerName || (await getCustomerOwnerName(conn, toAcc.customerId));

      await createNotificationInTx(conn, {
        customerId: fromAcc.customerId,
        bankAccountId: fromAcc.id,
        transactionId: txId,
        accountNumber: fromAcc.accountNumber,
        accountType: fromAcc.accountType,
        ownerName: fromOwnerName,
        category: fromAcc.accountType === 'SAVINGS' ? 'SAVINGS' : 'BALANCE',
        direction: 'DEBIT',
        amount: params.amount,
        balanceBefore: fromAcc.availableBalance,
        balanceAfter: fromAfter,
        traceId,
        title: `${accountTypeDisplay(fromAcc.accountType)} -${formatVndText(params.amount)}`,
        message: `${accountTypeDisplay(fromAcc.accountType)} ${fromAcc.accountNumber} (${fromOwnerName}) giảm ${formatVndText(params.amount)} chuyển đến ${accountTypeDisplay(toAcc.accountType)} ${toAcc.accountNumber} (${toOwnerName}). Số dư mới: ${formatVndText(fromAfter)}. Mã GD: ${traceId}. Nội dung: ${params.content}`,
        metadata: {
          operation: 'INTERNAL_TRANSFER',
          counterpartyAccount: toAcc.accountNumber,
          counterpartyType: toAcc.accountType,
          counterpartyName: toOwnerName,
          content: params.content,
        },
      });

      await createNotificationInTx(conn, {
        customerId: toAcc.customerId,
        bankAccountId: toAcc.id,
        transactionId: txId,
        accountNumber: toAcc.accountNumber,
        accountType: toAcc.accountType,
        ownerName: toOwnerName,
        category: toAcc.accountType === 'SAVINGS' ? 'SAVINGS' : 'BALANCE',
        direction: 'CREDIT',
        amount: params.amount,
        balanceBefore: toAcc.availableBalance,
        balanceAfter: toAfter,
        traceId,
        title: `${accountTypeDisplay(toAcc.accountType)} +${formatVndText(params.amount)}`,
        message: `${accountTypeDisplay(toAcc.accountType)} ${toAcc.accountNumber} (${toOwnerName}) tăng ${formatVndText(params.amount)} nhận từ ${accountTypeDisplay(fromAcc.accountType)} ${fromAcc.accountNumber} (${fromOwnerName}). Số dư mới: ${formatVndText(toAfter)}. Mã GD: ${traceId}. Nội dung: ${params.content}`,
        metadata: {
          operation: 'INTERNAL_TRANSFER',
          counterpartyAccount: fromAcc.accountNumber,
          counterpartyType: fromAcc.accountType,
          counterpartyName: fromOwnerName,
          content: params.content,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: 'INTERNAL_TRANSFER',
        title: 'Chuyển tiền nội bộ PHL',
        amount: params.amount,
        fee: 0,
        fromAccountNumber: fromAcc.accountNumber,
        toAccountNumber: toAcc.accountNumber,
        counterpartyName: toOwnerName,
        content: params.content,
        metadata: { fromAccountType: fromAcc.accountType, toAccountType: toAcc.accountType },
      });

      const [created] = await conn.query<TransactionRow[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );
      return { txRecord: created[0], receiptId: receipt.receiptId };
    });
    authorization.complete();
    dispatchReceiptEmailAsync(txRecord.receiptId);

    return { idempotentReplay: false, transaction: txRecord.txRecord };
  } catch (error) {
    authorization.release();
    throw error;
  }
}

export async function depositOrWithdraw(params: {
  userId: number;
  customerId: number;
  accountNumber: string;
  amount: number;
  mode: 'DEPOSIT' | 'WITHDRAW';
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền phải lớn hơn 0');
  }

  const [existing] = await pool.query<TransactionRow[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existing[0]) {
    await assertReplayOwner(existing[0], params.customerId, params.accountNumber, params.amount);
    return { idempotentReplay: true, transaction: existing[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: params.mode },
    params.otpCode,
    params.ekycToken,
  );
  try {
    const txRecord = await withTransaction(async (conn) => {
      const [rows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.accountNumber, params.customerId],
      );
      const acc = rows[0];
      if (!acc || acc.status !== 'ACTIVE') {
        throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Tài khoản không hợp lệ hoặc đang bị khóa');
      }
      if (!isTransactableDepositAccount(acc.accountType)) {
        throw new AppError(
          400,
          'INVALID_ACCOUNT_TYPE',
          'Tài khoản vay thế chấp không hỗ trợ nạp/rút trực tiếp; vui lòng dùng chức năng thanh toán kỳ vay',
        );
      }
      if (params.mode === 'WITHDRAW' && acc.availableBalance < params.amount) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ');
      }

      const delta = params.mode === 'DEPOSIT' ? params.amount : -params.amount;
      const after = acc.availableBalance + delta;
      const traceId = buildTraceId();
      const accLabel = accountTypeLabel(acc.accountType);

      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, ?, 'PHL', 'CHINH CHU', ?, 0, ?, ?, 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          params.mode === 'WITHDRAW' ? acc.id : null,
          params.mode === 'DEPOSIT' ? acc.id : null,
          params.amount,
          params.mode === 'DEPOSIT' ? `Nạp tiền vào ${accLabel}` : `Rút tiền khỏi ${accLabel}`,
          params.mode,
        ],
      );

      const txId = txInsert.insertId;
      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [acc.currentBalance + delta, after, acc.id],
      );

      if (params.mode === 'DEPOSIT' && acc.accountType === 'SAVINGS') {
        await conn.query(
          'UPDATE SavingsAccount SET depositDate = COALESCE(depositDate, CURDATE()) WHERE bankAccountId = ?',
          [acc.id],
        );
      }

      await conn.query(
        `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
        [
          txId,
          acc.id,
          delta,
          acc.availableBalance,
          after,
          params.mode === 'DEPOSIT' ? 'CREDIT' : 'DEBIT',
        ],
      );

      const ownerName = await getCustomerOwnerName(conn, acc.customerId);
      const isDeposit = params.mode === 'DEPOSIT';
      await createNotificationInTx(conn, {
        customerId: acc.customerId,
        bankAccountId: acc.id,
        transactionId: txId,
        accountNumber: acc.accountNumber,
        accountType: acc.accountType,
        ownerName,
        category: acc.accountType === 'SAVINGS' ? 'SAVINGS' : 'BALANCE',
        direction: isDeposit ? 'CREDIT' : 'DEBIT',
        amount: params.amount,
        balanceBefore: acc.availableBalance,
        balanceAfter: after,
        traceId,
        title: `${accountTypeDisplay(acc.accountType)} ${isDeposit ? '+' : '-'}${formatVndText(params.amount)}`,
        message: `${accountTypeDisplay(acc.accountType)} ${acc.accountNumber} (${ownerName}) ${isDeposit ? 'nạp tiền +' : 'rút tiền -'}${formatVndText(params.amount)}. Số dư mới: ${formatVndText(after)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: params.mode,
          content: isDeposit ? `Nạp tiền vào ${accLabel}` : `Rút tiền khỏi ${accLabel}`,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: params.mode,
        title: isDeposit ? 'Nạp tiền vào tài khoản' : 'Rút tiền khỏi tài khoản',
        amount: params.amount,
        fee: 0,
        fromAccountNumber: isDeposit ? null : acc.accountNumber,
        toAccountNumber: isDeposit ? acc.accountNumber : null,
        counterpartyName: ownerName,
        content: isDeposit ? `Nạp tiền vào ${accLabel}` : `Rút tiền khỏi ${accLabel}`,
        metadata: { operation: params.mode, accountType: acc.accountType },
      });

      const [created] = await conn.query<TransactionRow[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );
      return { txRecord: created[0], receiptId: receipt.receiptId };
    });
    authorization.complete();
    dispatchReceiptEmailAsync(txRecord.receiptId);

    return { idempotentReplay: false, transaction: txRecord.txRecord };
  } catch (error) {
    authorization.release();
    throw error;
  }
}

export async function getTransactionReceipt(customerId: number, traceId: string) {
  return getReceiptByTraceId(customerId, traceId);
}

export async function interbankTransfer(params: {
  userId: number;
  customerId: number;
  fromAccountNumber: string;
  toBankCode: string;
  toAccountNumber: string;
  toAccName: string;
  amount: number;
  content: string;
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền giao dịch phải lớn hơn 0');
  }

  const [existing] = await pool.query<TransactionRow[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existing[0]) {
    await assertReplayOwner(
      existing[0],
      params.customerId,
      params.fromAccountNumber,
      params.amount,
    );
    return { idempotentReplay: true, transaction: existing[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: 'INTERBANK' },
    params.otpCode,
    params.ekycToken,
  );
  try {
    const fee = params.amount >= 500_000 ? 0 : 3300; // Napas 24/7 sandbox fee policy
    const totalDebit = params.amount + fee;

    const txRecord = await withTransaction(async (conn) => {
      const [fromRows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.fromAccountNumber, params.customerId],
      );
      const fromAcc = fromRows[0];
      if (!fromAcc || fromAcc.accountType !== 'CHECKING' || fromAcc.status !== 'ACTIVE') {
        throw new AppError(400, 'INVALID_SOURCE_ACCOUNT', 'Tài khoản nguồn không hợp lệ');
      }
      if (fromAcc.availableBalance < totalDebit) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ (gồm phí)');
      }

      const traceId = buildTraceId();
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'INTERBANK_TRANSFER', 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          fromAcc.id,
          params.toBankCode.toUpperCase(),
          `${params.toAccName.toUpperCase()} (${params.toAccountNumber})`,
          params.amount,
          fee,
          params.content,
        ],
      );

      const txId = txInsert.insertId;
      const after = fromAcc.availableBalance - totalDebit;

      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [fromAcc.currentBalance - totalDebit, after, fromAcc.id],
      );

      await conn.query(
        `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW())`,
        [txId, fromAcc.id, -totalDebit, fromAcc.availableBalance, after],
      );

      const ownerName = await getCustomerOwnerName(conn, fromAcc.customerId);
      await createNotificationInTx(conn, {
        customerId: fromAcc.customerId,
        bankAccountId: fromAcc.id,
        transactionId: txId,
        accountNumber: fromAcc.accountNumber,
        accountType: fromAcc.accountType,
        ownerName,
        category: 'BALANCE',
        direction: 'DEBIT',
        amount: totalDebit,
        balanceBefore: fromAcc.availableBalance,
        balanceAfter: after,
        traceId,
        title: `${accountTypeDisplay(fromAcc.accountType)} -${formatVndText(totalDebit)}`,
        message: `${accountTypeDisplay(fromAcc.accountType)} ${fromAcc.accountNumber} (${ownerName}) chuyển liên ngân hàng ${formatVndText(params.amount)} (phí ${formatVndText(fee)}) đến ${params.toBankCode.toUpperCase()} - ${params.toAccName.toUpperCase()}. Số dư mới: ${formatVndText(after)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: 'INTERBANK_TRANSFER',
          toBankCode: params.toBankCode.toUpperCase(),
          toAccountNumber: params.toAccountNumber,
          toAccName: params.toAccName,
          fee,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: 'INTERBANK_TRANSFER',
        title: `Chuyển tiền liên ngân hàng (${params.toBankCode.toUpperCase()})`,
        amount: params.amount,
        fee,
        fromAccountNumber: fromAcc.accountNumber,
        toAccountNumber: params.toAccountNumber,
        counterpartyName: `${params.toAccName.toUpperCase()} · ${params.toBankCode.toUpperCase()}`,
        content: params.content,
        metadata: { toBankCode: params.toBankCode.toUpperCase(), gateway: 'NAPAS_247_SANDBOX' },
      });

      const [created] = await conn.query<TransactionRow[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );
      return { txRecord: created[0], receiptId: receipt.receiptId };
    });
    authorization.complete();
    dispatchReceiptEmailAsync(txRecord.receiptId);

    return {
      idempotentReplay: false,
      gateway: 'NAPAS_247_SANDBOX',
      transaction: txRecord.txRecord,
    };
  } catch (error) {
    authorization.release();
    throw error;
  }
}

export async function gatewayPayment(params: {
  userId: number;
  customerId: number;
  fromAccountNumber: string;
  provider: 'VNPAY' | 'STRIPE';
  merchantName: string;
  amount: number;
  orderInfo: string;
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền thanh toán phải lớn hơn 0');
  }

  const [existing] = await pool.query<TransactionRow[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existing[0]) {
    await assertReplayOwner(
      existing[0],
      params.customerId,
      params.fromAccountNumber,
      params.amount,
    );
    return { idempotentReplay: true, transaction: existing[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: 'GATEWAY' },
    params.otpCode,
    params.ekycToken,
  );
  try {
    const txRecord = await withTransaction(async (conn) => {
      const [fromRows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.fromAccountNumber, params.customerId],
      );
      const fromAcc = fromRows[0];
      if (!fromAcc || fromAcc.accountType !== 'CHECKING' || fromAcc.status !== 'ACTIVE') {
        throw new AppError(400, 'INVALID_SOURCE_ACCOUNT', 'Tài khoản nguồn không hợp lệ');
      }
      if (fromAcc.availableBalance < params.amount) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ');
      }

      const traceId = buildTraceId();
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          fromAcc.id,
          params.provider,
          params.merchantName.toUpperCase(),
          params.amount,
          params.orderInfo,
          `${params.provider}_PAYMENT`,
        ],
      );

      const txId = txInsert.insertId;
      const after = fromAcc.availableBalance - params.amount;

      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [fromAcc.currentBalance - params.amount, after, fromAcc.id],
      );

      await conn.query(
        `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW())`,
        [txId, fromAcc.id, -params.amount, fromAcc.availableBalance, after],
      );

      const ownerName = await getCustomerOwnerName(conn, fromAcc.customerId);
      await createNotificationInTx(conn, {
        customerId: fromAcc.customerId,
        bankAccountId: fromAcc.id,
        transactionId: txId,
        accountNumber: fromAcc.accountNumber,
        accountType: fromAcc.accountType,
        ownerName,
        category: 'BALANCE',
        direction: 'DEBIT',
        amount: params.amount,
        balanceBefore: fromAcc.availableBalance,
        balanceAfter: after,
        traceId,
        title: `${accountTypeDisplay(fromAcc.accountType)} -${formatVndText(params.amount)}`,
        message: `${accountTypeDisplay(fromAcc.accountType)} ${fromAcc.accountNumber} (${ownerName}) thanh toán ${formatVndText(params.amount)} qua ${params.provider} cho ${params.merchantName.toUpperCase()}. Số dư mới: ${formatVndText(after)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: `${params.provider}_PAYMENT`,
          merchantName: params.merchantName,
          orderInfo: params.orderInfo,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: 'GATEWAY_PAYMENT',
        title: `Thanh toán qua ${params.provider}`,
        amount: params.amount,
        fee: 0,
        fromAccountNumber: fromAcc.accountNumber,
        toAccountNumber: null,
        counterpartyName: `${params.merchantName.toUpperCase()} (${params.provider})`,
        content: params.orderInfo,
        metadata: { provider: params.provider, merchantName: params.merchantName },
      });

      const [created] = await conn.query<TransactionRow[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );
      return { txRecord: created[0], receiptId: receipt.receiptId };
    });
    authorization.complete();
    dispatchReceiptEmailAsync(txRecord.receiptId);

    return {
      idempotentReplay: false,
      provider: params.provider,
      sandboxRedirectUrl: `https://sandbox.${params.provider.toLowerCase()}.local/receipt/${txRecord.txRecord.traceId}`,
      transaction: txRecord.txRecord,
    };
  } catch (error) {
    authorization.release();
    throw error;
  }
}

interface MortgageLoanRow extends RowDataPacket {
  id: number;
  bankAccountId: number;
  loanAmount: number;
  remainingPrincipal: number;
  interestRate: number;
  termMonths: number;
  repaymentCycle: string;
  mortgageBankAccountId: number;
  mortgageAccountNumber: string;
  mortgageCurrentBalance: number;
  mortgageStatus: string;
}

interface RepaymentScheduleRow extends RowDataPacket {
  id: number;
  loanId: number;
  periodNo: number;
  dueDate: Date | string;
  principalAmount: number;
  interestAmount: number;
  totalAmount: number;
  status: string;
}

export async function payMortgageInstallment(params: {
  userId: number;
  customerId: number;
  fromAccountNumber: string;
  loanId: number;
  periodNo: number;
  amount: number;
  idempotencyKey: string;
  otpCode: string;
  ekycToken?: string;
}) {
  if (params.amount <= 0) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền thanh toán phải lớn hơn 0');
  }

  const [existing] = await pool.query<TransactionRow[]>(
    'SELECT * FROM Transaction WHERE idempotencyKey = ? LIMIT 1',
    [params.idempotencyKey],
  );
  if (existing[0]) {
    await assertReplayOwner(
      existing[0],
      params.customerId,
      params.fromAccountNumber,
      params.amount,
    );
    return { idempotentReplay: true, transaction: existing[0] };
  }

  const authorization = await authorizeTransaction(
    params.userId,
    { ...params, operation: 'MORTGAGE_PAYMENT' },
    params.otpCode,
    params.ekycToken,
  );
  try {
    const result = await withTransaction(async (conn) => {
      const [fromRows] = await conn.query<BankAccountRow[]>(
        'SELECT * FROM BankAccount WHERE accountNumber = ? AND customerId = ? FOR UPDATE',
        [params.fromAccountNumber, params.customerId],
      );
      const fromAcc = fromRows[0];
      if (!fromAcc || fromAcc.status !== 'ACTIVE') {
        throw new AppError(404, 'SOURCE_ACCOUNT_NOT_FOUND', 'Tài khoản nguồn không hợp lệ hoặc đang khóa');
      }
      if (!isTransactableDepositAccount(fromAcc.accountType)) {
        throw new AppError(
          400,
          'INVALID_ACCOUNT_TYPE',
          'Chỉ tài khoản thanh toán hoặc tiết kiệm mới được dùng để thanh toán khoản vay',
        );
      }
      if (fromAcc.availableBalance < params.amount) {
        throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư khả dụng không đủ');
      }

      const [loanRows] = await conn.query<MortgageLoanRow[]>(
        `SELECT ml.*, ba.id AS mortgageBankAccountId, ba.accountNumber AS mortgageAccountNumber,
                ba.currentBalance AS mortgageCurrentBalance, ba.status AS mortgageStatus
         FROM MortgageLoan ml
         JOIN BankAccount ba ON ba.id = ml.bankAccountId
         WHERE ml.id = ? AND ba.customerId = ?
         FOR UPDATE`,
        [params.loanId, params.customerId],
      );
      const loan = loanRows[0];
      if (!loan || loan.mortgageStatus !== 'ACTIVE') {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'Không tìm thấy khoản vay thế chấp hợp lệ');
      }

      const [scheduleRows] = await conn.query<RepaymentScheduleRow[]>(
        'SELECT * FROM RepaymentSchedule WHERE loanId = ? AND periodNo = ? FOR UPDATE',
        [params.loanId, params.periodNo],
      );
      const schedule = scheduleRows[0];
      if (!schedule) {
        throw new AppError(404, 'SCHEDULE_NOT_FOUND', 'Không tìm thấy kỳ trả nợ');
      }
      if (schedule.status === 'PAID') {
        throw new AppError(409, 'SCHEDULE_ALREADY_PAID', 'Kỳ trả nợ này đã được thanh toán');
      }

      const [earlierUnpaid] = await conn.query<RowDataPacket[]>(
        "SELECT periodNo FROM RepaymentSchedule WHERE loanId = ? AND periodNo < ? AND status != 'PAID' LIMIT 1",
        [params.loanId, params.periodNo],
      );
      if (earlierUnpaid[0]) {
        throw new AppError(
          400,
          'EARLIER_PERIOD_UNPAID',
          `Vui lòng thanh toán kỳ ${earlierUnpaid[0].periodNo} trước`,
        );
      }

      const totalAmount = Number(schedule.totalAmount);
      if (params.amount !== totalAmount) {
        throw new AppError(
          400,
          'INVALID_REPAYMENT_AMOUNT',
          `Số tiền thanh toán phải khớp đúng số tiền kỳ vay (${totalAmount} VNĐ)`,
        );
      }

      const traceId = buildTraceId();
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
         (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
         VALUES (?, ?, ?, ?, 'PHL', ?, ?, 0, ?, 'MORTGAGE_PAYMENT', 'SUCCESS', NOW())`,
        [
          traceId,
          params.idempotencyKey,
          fromAcc.id,
          loan.mortgageBankAccountId,
          `KHOAN VAY ${loan.mortgageAccountNumber}`,
          totalAmount,
          `Thanh toán kỳ ${schedule.periodNo} khoản vay ${loan.mortgageAccountNumber}`,
        ],
      );

      const txId = txInsert.insertId;
      const fromAfter = fromAcc.availableBalance - totalAmount;
      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [fromAcc.currentBalance - totalAmount, fromAfter, fromAcc.id],
      );

      const previousPrincipal = Number(loan.remainingPrincipal);
      const principalApplied = Math.min(previousPrincipal, Number(schedule.principalAmount));
      const newRemainingPrincipal = Math.max(0, previousPrincipal - principalApplied);

      await conn.query('UPDATE MortgageLoan SET remainingPrincipal = ? WHERE id = ?', [
        newRemainingPrincipal,
        loan.id,
      ]);
      await conn.query('UPDATE BankAccount SET currentBalance = ? WHERE id = ?', [
        newRemainingPrincipal,
        loan.mortgageBankAccountId,
      ]);
      await conn.query("UPDATE RepaymentSchedule SET status = 'PAID', paidAt = NOW() WHERE id = ?", [
        schedule.id,
      ]);

      const ownerName = await getCustomerOwnerName(conn, params.customerId);

      await ensureNextRepaymentSchedule(conn, {
        id: loan.id,
        loanAmount: loan.loanAmount,
        remainingPrincipal: newRemainingPrincipal,
        interestRate: loan.interestRate,
        termMonths: loan.termMonths,
        repaymentCycle: loan.repaymentCycle,
        ownerName,
      });

      await conn.query(
        `INSERT INTO BalanceFluctuation
         (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
         VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW()), (?, ?, ?, ?, ?, 'DEBIT', NOW())`,
        [
          txId,
          fromAcc.id,
          -totalAmount,
          fromAcc.availableBalance,
          fromAfter,
          txId,
          loan.mortgageBankAccountId,
          -principalApplied,
          previousPrincipal,
          newRemainingPrincipal,
        ],
      );

      await createNotificationInTx(conn, {
        customerId: params.customerId,
        bankAccountId: fromAcc.id,
        transactionId: txId,
        accountNumber: fromAcc.accountNumber,
        accountType: fromAcc.accountType,
        ownerName,
        category: fromAcc.accountType === 'SAVINGS' ? 'SAVINGS' : 'BALANCE',
        direction: 'DEBIT',
        amount: totalAmount,
        balanceBefore: fromAcc.availableBalance,
        balanceAfter: fromAfter,
        traceId,
        title: `${accountTypeDisplay(fromAcc.accountType)} -${formatVndText(totalAmount)}`,
        message: `${accountTypeDisplay(fromAcc.accountType)} ${fromAcc.accountNumber} (${ownerName}) thanh toán kỳ ${schedule.periodNo} khoản vay ${loan.mortgageAccountNumber} số tiền ${formatVndText(totalAmount)}. Số dư mới: ${formatVndText(fromAfter)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: 'MORTGAGE_PAYMENT',
          loanId: loan.id,
          periodNo: schedule.periodNo,
          mortgageAccountNumber: loan.mortgageAccountNumber,
        },
      });

      await createNotificationInTx(conn, {
        customerId: params.customerId,
        bankAccountId: loan.mortgageBankAccountId,
        transactionId: txId,
        accountNumber: loan.mortgageAccountNumber,
        accountType: 'MORTGAGE',
        ownerName,
        category: 'MORTGAGE',
        direction: 'DEBIT',
        amount: principalApplied,
        balanceBefore: previousPrincipal,
        balanceAfter: newRemainingPrincipal,
        traceId,
        title: `Khoản vay ${loan.mortgageAccountNumber} đã trả kỳ ${schedule.periodNo}`,
        message: `Khoản vay thế chấp ${loan.mortgageAccountNumber} (${ownerName}) đã thanh toán kỳ ${schedule.periodNo}. Dư nợ gốc giảm ${formatVndText(principalApplied)}, còn lại: ${formatVndText(newRemainingPrincipal)}. Mã GD: ${traceId}.`,
        metadata: {
          operation: 'MORTGAGE_PAYMENT',
          loanId: loan.id,
          periodNo: schedule.periodNo,
          totalPaid: totalAmount,
        },
      });

      const receipt = await createReceiptInTx(conn, {
        transactionId: txId,
        customerId: params.customerId,
        traceId,
        category: 'MORTGAGE_REPAYMENT',
        title: `Thanh toán kỳ ${schedule.periodNo} vay thế chấp`,
        amount: totalAmount,
        fee: 0,
        fromAccountNumber: fromAcc.accountNumber,
        toAccountNumber: loan.mortgageAccountNumber,
        counterpartyName: 'PHL Mortgage Loan',
        content: `Thanh toán kỳ ${schedule.periodNo} hợp đồng vay ${loan.mortgageAccountNumber}`,
        metadata: {
          loanId: loan.id,
          periodNo: schedule.periodNo,
          remainingPrincipal: newRemainingPrincipal,
        },
      });

      const [created] = await conn.query<TransactionRow[]>(
        'SELECT * FROM Transaction WHERE id = ? LIMIT 1',
        [txId],
      );
      return {
        receiptId: receipt.receiptId,
        payload: {
          idempotentReplay: false,
          transaction: created[0],
          loan: {
            id: loan.id,
            remainingPrincipal: newRemainingPrincipal,
          },
          schedule: {
            periodNo: schedule.periodNo,
            status: 'PAID',
          },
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
