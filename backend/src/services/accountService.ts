import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool, withTransaction } from '../config/db';
import { ensureNextRepaymentSchedule } from './mortgageScheduleHelper';
import { AppError } from '../utils/errors';

export async function getCustomerAccounts(customerId: number) {
  const [accounts] = await pool.query<RowDataPacket[]>(
    `SELECT ba.*,
            sa.termMonths AS savingsTermMonths, sa.interestRate AS savingsInterestRate,
            sa.depositDate, sa.maturityDate, sa.productType, sa.accruedInterest,
            ml.id AS loanId, ml.loanAmount, ml.remainingPrincipal,
            ml.interestRate AS loanInterestRate, ml.termMonths AS loanTermMonths,
            ml.repaymentCycle, ml.collateralInfo
     FROM BankAccount ba
     LEFT JOIN SavingsAccount sa ON sa.bankAccountId = ba.id
     LEFT JOIN MortgageLoan ml ON ml.bankAccountId = ba.id
     WHERE ba.customerId = ?
     ORDER BY FIELD(ba.accountType, 'CHECKING', 'SAVINGS', 'MORTGAGE'), ba.id ASC`,
    [customerId],
  );

  return accounts;
}

export async function getAccountByNumber(accountNumber: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ba.id, ba.accountNumber, ba.accountType, ba.status, cp.fullName AS ownerName
     FROM BankAccount ba
     JOIN CustomerProfile cp ON cp.id = ba.customerId
     WHERE ba.accountNumber = ? LIMIT 1`,
    [accountNumber.trim()],
  );
  if (!rows[0]) {
    throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy số tài khoản này');
  }
  return rows[0];
}

export async function getSavingsSummary(customerId: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ba.accountNumber, ba.currentBalance, ba.status,
            sa.termMonths, sa.interestRate, sa.depositDate, sa.maturityDate,
            sa.productType, sa.accruedInterest
     FROM BankAccount ba
     JOIN SavingsAccount sa ON sa.bankAccountId = ba.id
     WHERE ba.customerId = ?`,
    [customerId],
  );
  return rows;
}

export async function getMortgageSchedules(customerId: number) {
  const [loans] = await pool.query<RowDataPacket[]>(
    `SELECT ml.*, ba.accountNumber, cp.fullName AS ownerName
     FROM MortgageLoan ml
     JOIN BankAccount ba ON ba.id = ml.bankAccountId
     JOIN CustomerProfile cp ON cp.id = ba.customerId
     WHERE ba.customerId = ?`,
    [customerId],
  );

  const results = [];
  for (const loan of loans) {
    await ensureNextRepaymentSchedule(pool, {
      id: Number(loan.id),
      loanAmount: Number(loan.loanAmount),
      remainingPrincipal: Number(loan.remainingPrincipal),
      interestRate: Number(loan.interestRate),
      termMonths: Number(loan.termMonths),
      repaymentCycle: String(loan.repaymentCycle || 'MONTHLY'),
      ownerName: loan.ownerName ? String(loan.ownerName) : null,
    });
    const [schedules] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM RepaymentSchedule WHERE loanId = ? ORDER BY periodNo ASC',
      [loan.id],
    );
    results.push({ ...loan, schedules });
  }
  return results;
}

export async function getAccountHistory(
  customerId: number,
  accountId?: number,
  options: { limit?: number; offset?: number } = {},
) {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);

  const params: unknown[] = [customerId];
  let accountFilter = '';
  if (accountId) {
    accountFilter = 'AND ba.id = ?';
    params.push(accountId);
  }
  params.push(limit, offset);

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT bf.id AS fluctuationId, bf.changeAmount, bf.balanceBefore, bf.balanceAfter,
            bf.type AS direction, bf.timestamp,
            ba.accountNumber, ba.accountType,
            t.id AS transactionId, t.traceId, t.amount, t.fee, t.content,
            t.type AS transactionType, t.status AS transactionStatus,
            t.toBankCode, t.toAccName
     FROM BalanceFluctuation bf
     JOIN BankAccount ba ON ba.id = bf.bankAccountId
     JOIN Transaction t ON t.id = bf.transactionId
     WHERE ba.customerId = ? ${accountFilter}
     ORDER BY bf.timestamp DESC, bf.id DESC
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

const SAVINGS_RATE_BY_TERM: Record<number, number> = {
  3: 4.5,
  6: 5.5,
  12: 5.8,
  24: 6.2,
};

const MORTGAGE_RATE_BY_TERM: Record<number, number> = {
  12: 7.5,
  24: 7.5,
  36: 7.5,
  60: 7.9,
  120: 8.2,
};

async function generateUniqueAccountNumber(
  conn: { query: typeof pool.query },
  prefix: string,
): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const candidate = `${prefix}${crypto.randomInt(100000, 999999)}`;
    const [existing] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM BankAccount WHERE accountNumber = ? LIMIT 1',
      [candidate],
    );
    if (!existing[0]) return candidate;
  }
  throw new AppError(500, 'ACCOUNT_GEN_FAILED', 'Không thể tạo số tài khoản mới');
}

export async function openCustomerSavingsAccount(
  customerId: number,
  params: { termMonths: number; initialDeposit: number; productType?: string },
) {
  const interestRate = SAVINGS_RATE_BY_TERM[params.termMonths];
  if (!interestRate) {
    throw new AppError(400, 'INVALID_TERM', 'Kỳ hạn tiết kiệm phải là 3, 6, 12 hoặc 24 tháng');
  }
  if (params.initialDeposit < 1_000_000) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền gửi tiết kiệm tối thiểu là 1.000.000 VNĐ');
  }

  return withTransaction(async (conn) => {
    const [checkingRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, accountNumber, currentBalance, availableBalance
       FROM BankAccount
       WHERE customerId = ? AND accountType = 'CHECKING' AND status = 'ACTIVE'
       ORDER BY id ASC LIMIT 1 FOR UPDATE`,
      [customerId],
    );
    const checking = checkingRows[0];
    if (!checking) {
      throw new AppError(404, 'CHECKING_NOT_FOUND', 'Không tìm thấy tài khoản thanh toán hoạt động');
    }
    if (Number(checking.availableBalance) < params.initialDeposit) {
      throw new AppError(400, 'INSUFFICIENT_BALANCE', 'Số dư tài khoản thanh toán không đủ');
    }

    const savingsAccNumber = await generateUniqueAccountNumber(conn, '190020');
    const [accInsert] = await conn.query<ResultSetHeader>(
      `INSERT INTO BankAccount
       (customerId, accountNumber, accountType, currentBalance, availableBalance, holdAmount, status, openedAt)
       VALUES (?, ?, 'SAVINGS', ?, ?, 0, 'ACTIVE', NOW())`,
      [customerId, savingsAccNumber, params.initialDeposit, params.initialDeposit],
    );
    const savingsBankAccId = accInsert.insertId;

    await conn.query(
      `INSERT INTO SavingsAccount
       (bankAccountId, termMonths, interestRate, depositDate, maturityDate, productType, accruedInterest)
       VALUES (?, ?, ?, CURDATE(), DATE_ADD(CURDATE(), INTERVAL ? MONTH), ?, 0)`,
      [
        savingsBankAccId,
        params.termMonths,
        interestRate,
        params.termMonths,
        params.productType?.trim() || 'Tiết kiệm trực tuyến có kỳ hạn',
      ],
    );

    const checkingAfter = Number(checking.availableBalance) - params.initialDeposit;
    await conn.query(
      'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
      [Number(checking.currentBalance) - params.initialDeposit, checkingAfter, checking.id],
    );

    const traceId = `TRC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`;
    const idem = `open-sav-${customerId}-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
    const [txInsert] = await conn.query<ResultSetHeader>(
      `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, ?, 'PHL', 'TAI KHOAN TIET KIEM', ?, 0, ?, 'SAVINGS_DEPOSIT', 'SUCCESS', NOW())`,
      [
        traceId,
        idem,
        checking.id,
        savingsBankAccId,
        params.initialDeposit,
        `Mở tài khoản tiết kiệm ${params.termMonths} tháng (${savingsAccNumber})`,
      ],
    );

    await conn.query(
      `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW()), (?, ?, ?, 0, ?, 'CREDIT', NOW())`,
      [
        txInsert.insertId,
        checking.id,
        -params.initialDeposit,
        checking.availableBalance,
        checkingAfter,
        txInsert.insertId,
        savingsBankAccId,
        params.initialDeposit,
        params.initialDeposit,
      ],
    );

    return {
      accountNumber: savingsAccNumber,
      termMonths: params.termMonths,
      interestRate,
      initialDeposit: params.initialDeposit,
    };
  });
}

export async function openCustomerMortgageLoan(
  customerId: number,
  params: {
    loanAmount: number;
    termMonths: number;
    collateralInfo: string;
    settleExistingLoan?: boolean;
  },
) {
  const interestRate = MORTGAGE_RATE_BY_TERM[params.termMonths];
  if (!interestRate) {
    throw new AppError(400, 'INVALID_TERM', 'Kỳ hạn vay phải là 12, 24, 36, 60 hoặc 120 tháng');
  }
  if (params.loanAmount < 10_000_000 || params.loanAmount > 10_000_000_000) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Số tiền vay phải từ 10.000.000 đến 10.000.000.000 VNĐ');
  }

  return withTransaction(async (conn) => {
    const [checkingRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, accountNumber, currentBalance, availableBalance
       FROM BankAccount
       WHERE customerId = ? AND accountType = 'CHECKING' AND status = 'ACTIVE'
       ORDER BY id ASC LIMIT 1 FOR UPDATE`,
      [customerId],
    );
    const checking = checkingRows[0];
    if (!checking) {
      throw new AppError(
        404,
        'CHECKING_NOT_FOUND',
        'Không tìm thấy tài khoản thanh toán hoạt động',
      );
    }

    let checkingCurrent = Number(checking.currentBalance);
    let checkingAvailable = Number(checking.availableBalance);

    const [existingLoans] = await conn.query<RowDataPacket[]>(
      `SELECT ml.id AS loanId, ml.bankAccountId, ml.remainingPrincipal, ba.accountNumber
       FROM MortgageLoan ml
       JOIN BankAccount ba ON ba.id = ml.bankAccountId
       WHERE ba.customerId = ? AND ml.remainingPrincipal > 0
       FOR UPDATE`,
      [customerId],
    );

    let settledOldLoanAmount = 0;
    if (existingLoans.length > 0) {
      settledOldLoanAmount = existingLoans.reduce(
        (sum, row) => sum + Number(row.remainingPrincipal || 0),
        0,
      );
      if (!params.settleExistingLoan) {
        throw new AppError(
          400,
          'EXISTING_LOAN_UNPAID',
          `Bạn đang có khoản vay cũ còn dư nợ ${settledOldLoanAmount.toLocaleString('vi-VN')} VNĐ. Vui lòng xác nhận tất toán khoản vay cũ trước khi vay mới.`,
        );
      }

      if (checkingAvailable < settledOldLoanAmount) {
        throw new AppError(
          400,
          'INSUFFICIENT_BALANCE',
          `Số dư tài khoản thanh toán không đủ để tất toán khoản vay cũ (cần ${settledOldLoanAmount.toLocaleString('vi-VN')} VNĐ)`,
        );
      }

      const checkingBeforeSettle = checkingAvailable;
      checkingCurrent -= settledOldLoanAmount;
      checkingAvailable -= settledOldLoanAmount;
      await conn.query(
        'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
        [checkingCurrent, checkingAvailable, checking.id],
      );

      const traceId = `TRC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`;
      const idem = `settle-loan-${customerId}-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
      const [txInsert] = await conn.query<ResultSetHeader>(
        `INSERT INTO Transaction
         (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
         VALUES (?, ?, ?, ?, 'PHL', 'TAT TOAN KHOAN VAY CU', ?, 0, ?, 'MORTGAGE_PAYMENT', 'SUCCESS', NOW())`,
        [
          traceId,
          idem,
          checking.id,
          existingLoans[0].bankAccountId,
          settledOldLoanAmount,
          `Tất toán khoản vay cũ (${existingLoans.map((l) => l.accountNumber).join(', ')})`,
        ],
      );

      await conn.query(
        `INSERT INTO BalanceFluctuation
         (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
         VALUES (?, ?, ?, ?, ?, 'DEBIT', NOW())`,
        [
          txInsert.insertId,
          checking.id,
          -settledOldLoanAmount,
          checkingBeforeSettle,
          checkingAvailable,
        ],
      );

      for (const oldLoan of existingLoans) {
        await conn.query('UPDATE MortgageLoan SET remainingPrincipal = 0 WHERE id = ?', [
          oldLoan.loanId,
        ]);
        await conn.query(
          "UPDATE BankAccount SET currentBalance = 0, status = 'CLOSED' WHERE id = ?",
          [oldLoan.bankAccountId],
        );
        await conn.query(
          `UPDATE RepaymentSchedule
           SET status = 'PAID', paidAt = COALESCE(paidAt, NOW())
           WHERE loanId = ? AND status IN ('PENDING', 'OVERDUE')`,
          [oldLoan.loanId],
        );
      }
    }

    const mortgageAccNumber = await generateUniqueAccountNumber(conn, '190030');
    const [accInsert] = await conn.query<ResultSetHeader>(
      `INSERT INTO BankAccount
       (customerId, accountNumber, accountType, currentBalance, availableBalance, holdAmount, status, openedAt)
       VALUES (?, ?, 'MORTGAGE', ?, 0, 0, 'ACTIVE', NOW())`,
      [customerId, mortgageAccNumber, params.loanAmount],
    );

    const [loanInsert] = await conn.query<ResultSetHeader>(
      `INSERT INTO MortgageLoan
       (bankAccountId, loanAmount, remainingPrincipal, interestRate, termMonths, repaymentCycle, collateralInfo)
       VALUES (?, ?, ?, ?, ?, 'MONTHLY', ?)`,
      [
        accInsert.insertId,
        params.loanAmount,
        params.loanAmount,
        interestRate,
        params.termMonths,
        params.collateralInfo.trim(),
      ],
    );
    const loanId = loanInsert.insertId;

    const principalPerPeriod = Math.round(params.loanAmount / params.termMonths);
    const monthlyRate = interestRate / 100 / 12;
    let remaining = params.loanAmount;

    for (let period = 1; period <= params.termMonths; period++) {
      const principal = period === params.termMonths ? remaining : principalPerPeriod;
      const interest = Math.round(remaining * monthlyRate);
      const total = principal + interest;
      remaining = Math.max(0, remaining - principal);

      await conn.query(
        `INSERT INTO RepaymentSchedule
         (loanId, periodNo, dueDate, principalAmount, interestAmount, totalAmount, status, paidAt)
         VALUES (?, ?, DATE_ADD(CURDATE(), INTERVAL ? MONTH), ?, ?, ?, 'PENDING', NULL)`,
        [loanId, period, period, principal, interest, total],
      );
    }

    // Giải ngân tiền vay vào tài khoản thanh toán chính (CHECKING)
    const checkingBeforeDisburse = checkingAvailable;
    checkingCurrent += params.loanAmount;
    checkingAvailable += params.loanAmount;
    await conn.query(
      'UPDATE BankAccount SET currentBalance = ?, availableBalance = ? WHERE id = ?',
      [checkingCurrent, checkingAvailable, checking.id],
    );

    const disburseTraceId = `TRC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`;
    const disburseIdem = `disburse-loan-${customerId}-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
    const [disburseTx] = await conn.query<ResultSetHeader>(
      `INSERT INTO Transaction
       (traceId, idempotencyKey, fromAccId, toAccId, toBankCode, toAccName, amount, fee, content, type, status, createdAt)
       VALUES (?, ?, ?, ?, 'PHL', 'GIAI NGAN KHOAN VAY', ?, 0, ?, 'DEPOSIT', 'SUCCESS', NOW())`,
      [
        disburseTraceId,
        disburseIdem,
        accInsert.insertId,
        checking.id,
        params.loanAmount,
        `Giải ngân khoản vay thế chấp (${mortgageAccNumber})`,
      ],
    );

    await conn.query(
      `INSERT INTO BalanceFluctuation
       (transactionId, bankAccountId, changeAmount, balanceBefore, balanceAfter, type, timestamp)
       VALUES (?, ?, ?, ?, ?, 'CREDIT', NOW())`,
      [
        disburseTx.insertId,
        checking.id,
        params.loanAmount,
        checkingBeforeDisburse,
        checkingAvailable,
      ],
    );

    return {
      loanId,
      accountNumber: mortgageAccNumber,
      loanAmount: params.loanAmount,
      termMonths: params.termMonths,
      interestRate,
      settledOldLoanAmount,
      disbursedToAccount: checking.accountNumber,
    };
  });
}
