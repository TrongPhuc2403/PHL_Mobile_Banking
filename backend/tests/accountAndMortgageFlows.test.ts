import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { pool } from '../src/config/db';
import { intentHash, transactionOtpType } from '../src/security/transactionIntent';
import {
  depositOrWithdraw,
  internalTransfer,
  payMortgageInstallment,
} from '../src/services/transactionService';

const USER_ID = 700001;
const CUSTOMER_ID = 700001;

interface MockAccount {
  id: number;
  customerId: number;
  accountNumber: string;
  accountType: 'CHECKING' | 'SAVINGS' | 'MORTGAGE';
  currentBalance: number;
  availableBalance: number;
  status: 'ACTIVE' | 'LOCKED';
  ownerName: string;
}

const state = {
  accounts: [] as MockAccount[],
  savings: [] as Array<{ id: number; bankAccountId: number; depositDate: string | null }>,
  loans: [] as Array<{
    id: number;
    bankAccountId: number;
    loanAmount: number;
    remainingPrincipal: number;
    interestRate: number;
    termMonths: number;
    repaymentCycle: string;
  }>,
  schedules: [] as Array<{
    id: number;
    loanId: number;
    periodNo: number;
    dueDate: string;
    principalAmount: number;
    interestAmount: number;
    totalAmount: number;
    status: string;
    paidAt: string | null;
  }>,
  transactions: [] as any[],
  fluctuations: [] as any[],
  notifications: [] as any[],
  otps: [] as any[],
  nextTxId: 1,
};

function resetState() {
  state.accounts = [
    {
      id: 1,
      customerId: CUSTOMER_ID,
      accountNumber: '52400028',
      accountType: 'CHECKING',
      currentBalance: 30_000_000,
      availableBalance: 30_000_000,
      status: 'ACTIVE',
      ownerName: 'Nguyen Trong Phuc',
    },
    {
      id: 2,
      customerId: CUSTOMER_ID,
      accountNumber: '190020010001',
      accountType: 'SAVINGS',
      currentBalance: 120_000_000,
      availableBalance: 120_000_000,
      status: 'ACTIVE',
      ownerName: 'Nguyen Trong Phuc',
    },
    {
      id: 3,
      customerId: CUSTOMER_ID,
      accountNumber: '190030010001',
      accountType: 'MORTGAGE',
      currentBalance: 850_000_000,
      availableBalance: 0,
      status: 'ACTIVE',
      ownerName: 'Nguyen Trong Phuc',
    },
  ];
  state.savings = [{ id: 1, bankAccountId: 2, depositDate: null }];
  state.loans = [
    {
      id: 1,
      bankAccountId: 3,
      loanAmount: 1_000_000_000,
      remainingPrincipal: 850_000_000,
      interestRate: 8.2,
      termMonths: 120,
      repaymentCycle: 'MONTHLY',
    },
  ];
  state.schedules = [
    {
      id: 1,
      loanId: 1,
      periodNo: 1,
      dueDate: '2026-10-15',
      principalAmount: 8_000_000,
      interestAmount: 1_500_000,
      totalAmount: 9_500_000,
      status: 'PAID',
      paidAt: '2026-10-14 09:00:00',
    },
    {
      id: 2,
      loanId: 1,
      periodNo: 2,
      dueDate: '2026-11-15',
      principalAmount: 8_000_000,
      interestAmount: 1_400_000,
      totalAmount: 9_400_000,
      status: 'PENDING',
      paidAt: null,
    },
    {
      id: 3,
      loanId: 1,
      periodNo: 3,
      dueDate: '2026-12-15',
      principalAmount: 8_000_000,
      interestAmount: 1_300_000,
      totalAmount: 9_300_000,
      status: 'PENDING',
      paidAt: null,
    },
  ];
  state.transactions = [];
  state.fluctuations = [];
  state.notifications = [];
  state.otps = [];
  state.nextTxId = 1;
}

function seedOtpForIntent(intent: unknown): string {
  const code = '123456';
  const hash = intentHash(USER_ID, intent);
  const otpType = transactionOtpType(hash);
  state.otps.push({
    id: state.otps.length + 1,
    userId: USER_ID,
    otpType,
    otpHash: bcrypt.hashSync(code, 4),
    expiresAt: new Date(Date.now() + 120_000),
    attempts: 0,
    isUsed: false,
  });
  return code;
}

const originalQuery = pool.query;
const originalGetConnection = pool.getConnection;

function handleSql(sql: string, values: any[] = []): [any, any] {
  const normalized = sql.replace(/\s+/g, ' ').trim();

  if (/^SELECT \* FROM Transaction WHERE idempotencyKey = \?/.test(normalized)) {
    const found = state.transactions.find((t) => t.idempotencyKey === values[0]);
    return [found ? [found] : [], []];
  }
  if (/^SELECT id FROM BankAccount WHERE customerId = \? AND accountNumber = \?/.test(normalized)) {
    const acc = state.accounts.find(
      (a) => a.customerId === values[0] && a.accountNumber === values[1],
    );
    return [acc ? [{ id: acc.id }] : [], []];
  }
  if (/^SELECT \* FROM OTPVerification WHERE userId = \? AND otpType = \?/.test(normalized)) {
    const matches = state.otps
      .filter((o) => o.userId === values[0] && o.otpType === values[1] && !o.isUsed)
      .sort((a, b) => b.id - a.id);
    return [matches.slice(0, 1), []];
  }
  if (/^UPDATE OTPVerification SET isUsed = TRUE WHERE id = \?/.test(normalized)) {
    const otp = state.otps.find((o) => o.id === values[0]);
    if (otp) otp.isUsed = true;
    return [{ affectedRows: 1 }, []];
  }
  if (/^UPDATE OTPVerification SET attempts = attempts \+ 1 WHERE id = \?/.test(normalized)) {
    const otp = state.otps.find((o) => o.id === values[0]);
    if (otp) otp.attempts += 1;
    return [{ affectedRows: 1 }, []];
  }
  if (/^SELECT \* FROM BankAccount WHERE accountNumber = \? AND customerId = \? FOR UPDATE/.test(normalized)) {
    const acc = state.accounts.find(
      (a) => a.accountNumber === values[0] && a.customerId === values[1],
    );
    return [acc ? [{ ...acc }] : [], []];
  }
  if (/^SELECT ba\.\*, cp\.fullName AS ownerName FROM BankAccount ba/.test(normalized)) {
    const acc = state.accounts.find((a) => a.accountNumber === values[0]);
    return [acc ? [{ ...acc }] : [], []];
  }
  if (/^SELECT ml\.\*, ba\.id AS mortgageBankAccountId/.test(normalized)) {
    const loan = state.loans.find((l) => l.id === values[0]);
    const ba = loan ? state.accounts.find((a) => a.id === loan.bankAccountId) : undefined;
    if (!loan || !ba || ba.customerId !== values[1]) return [[], []];
    return [
      [
        {
          ...loan,
          mortgageBankAccountId: ba.id,
          mortgageAccountNumber: ba.accountNumber,
          mortgageCurrentBalance: ba.currentBalance,
          mortgageStatus: ba.status,
        },
      ],
      [],
    ];
  }
  if (/^SELECT \* FROM RepaymentSchedule WHERE loanId = \? ORDER BY periodNo ASC/.test(normalized)) {
    const rows = state.schedules
      .filter((s) => s.loanId === values[0])
      .sort((a, b) => a.periodNo - b.periodNo)
      .map((s) => ({ ...s }));
    return [rows, []];
  }
  if (/^SELECT \* FROM RepaymentSchedule WHERE loanId = \? AND periodNo = \? FOR UPDATE/.test(normalized)) {
    const row = state.schedules.find((s) => s.loanId === values[0] && s.periodNo === values[1]);
    return [row ? [{ ...row }] : [], []];
  }
  if (/^SELECT periodNo FROM RepaymentSchedule WHERE loanId = \? AND periodNo < \? AND status != 'PAID'/.test(normalized)) {
    const row = state.schedules.find(
      (s) => s.loanId === values[0] && s.periodNo < values[1] && s.status !== 'PAID',
    );
    return [row ? [{ periodNo: row.periodNo }] : [], []];
  }
  if (/^INSERT INTO Transaction/.test(normalized)) {
    const txId = state.nextTxId++;
    let row: any;
    if (normalized.includes("'INTERNAL_TRANSFER'")) {
      row = {
        id: txId,
        traceId: values[0],
        idempotencyKey: values[1],
        fromAccId: values[2],
        toAccId: values[3],
        toBankCode: 'PHL',
        toAccName: values[4],
        amount: values[5],
        fee: 0,
        content: values[6],
        type: 'INTERNAL_TRANSFER',
        status: 'SUCCESS',
        createdAt: new Date(),
      };
    } else if (normalized.includes("'MORTGAGE_PAYMENT'")) {
      row = {
        id: txId,
        traceId: values[0],
        idempotencyKey: values[1],
        fromAccId: values[2],
        toAccId: values[3],
        toBankCode: 'PHL',
        toAccName: values[4],
        amount: values[5],
        fee: 0,
        content: values[6],
        type: 'MORTGAGE_PAYMENT',
        status: 'SUCCESS',
        createdAt: new Date(),
      };
    } else {
      row = {
        id: txId,
        traceId: values[0],
        idempotencyKey: values[1],
        fromAccId: values[2],
        toAccId: values[3],
        toBankCode: 'PHL',
        toAccName: 'CHINH CHU',
        amount: values[4],
        fee: 0,
        content: values[5],
        type: values[6],
        status: 'SUCCESS',
        createdAt: new Date(),
      };
    }
    state.transactions.push(row);
    return [{ insertId: txId, affectedRows: 1 }, []];
  }
  if (/^UPDATE BankAccount SET currentBalance = \?, availableBalance = \? WHERE id = \?/.test(normalized)) {
    const acc = state.accounts.find((a) => a.id === values[2]);
    if (acc) {
      acc.currentBalance = values[0];
      acc.availableBalance = values[1];
    }
    return [{ affectedRows: 1 }, []];
  }
  if (/^UPDATE BankAccount SET currentBalance = \? WHERE id = \?/.test(normalized)) {
    const acc = state.accounts.find((a) => a.id === values[1]);
    if (acc) acc.currentBalance = values[0];
    return [{ affectedRows: 1 }, []];
  }
  if (/^UPDATE SavingsAccount SET depositDate = COALESCE/.test(normalized)) {
    const sav = state.savings.find((s) => s.bankAccountId === values[0]);
    if (sav && !sav.depositDate) sav.depositDate = '2026-12-04';
    return [{ affectedRows: 1 }, []];
  }
  if (/^UPDATE MortgageLoan SET remainingPrincipal = \? WHERE id = \?/.test(normalized)) {
    const loan = state.loans.find((l) => l.id === values[1]);
    if (loan) loan.remainingPrincipal = values[0];
    return [{ affectedRows: 1 }, []];
  }
  if (/^UPDATE RepaymentSchedule SET status = 'PAID', paidAt = NOW\(\) WHERE id = \?/.test(normalized)) {
    const sched = state.schedules.find((s) => s.id === values[0]);
    if (sched) {
      sched.status = 'PAID';
      sched.paidAt = '2026-12-04 09:05:00';
    }
    return [{ affectedRows: 1 }, []];
  }
  if (/^INSERT IGNORE INTO RepaymentSchedule/.test(normalized)) {
    const withOwner = normalized.includes('ownerName');
    const [loanId, ownerName, periodNo, dueDate, principalAmount, interestAmount, totalAmount] =
      withOwner ? values : [values[0], null, values[1], values[2], values[3], values[4], values[5]];
    const exists = state.schedules.some((s) => s.loanId === loanId && s.periodNo === periodNo);
    if (!exists) {
      const nextId = state.schedules.reduce((max, s) => Math.max(max, s.id), 0) + 1;
      state.schedules.push({
        id: nextId,
        loanId,
        ownerName,
        periodNo,
        dueDate,
        principalAmount,
        interestAmount,
        totalAmount,
        status: 'PENDING',
        paidAt: null,
      });
      return [{ affectedRows: 1, insertId: nextId }, []];
    }
    return [{ affectedRows: 0, insertId: 0 }, []];
  }
  if (/^INSERT INTO BalanceFluctuation/.test(normalized)) {
    if (values.length === 10) {
      state.fluctuations.push(
        {
          transactionId: values[0],
          bankAccountId: values[1],
          changeAmount: values[2],
          balanceBefore: values[3],
          balanceAfter: values[4],
        },
        {
          transactionId: values[5],
          bankAccountId: values[6],
          changeAmount: values[7],
          balanceBefore: values[8],
          balanceAfter: values[9],
        },
      );
    } else {
      state.fluctuations.push({
        transactionId: values[0],
        bankAccountId: values[1],
        changeAmount: values[2],
        balanceBefore: values[3],
        balanceAfter: values[4],
        type: values[5],
      });
    }
    return [{ insertId: state.fluctuations.length, affectedRows: 1 }, []];
  }
  if (/^SELECT \* FROM Transaction WHERE id = \? LIMIT 1/.test(normalized)) {
    const tx = state.transactions.find((t) => t.id === values[0]);
    return [tx ? [tx] : [], []];
  }
  if (/^SELECT fullName FROM CustomerProfile WHERE id = \? LIMIT 1/.test(normalized)) {
    return [[{ fullName: 'Nguyen Trong Phuc' }], []];
  }
  if (/^INSERT INTO Notification/.test(normalized)) {
    state.notifications.push({
      id: state.notifications.length + 1,
      customerId: values[0],
      bankAccountId: values[1],
      transactionId: values[2],
      accountNumber: values[3],
      accountType: values[4],
      ownerName: values[5],
      category: values[6],
      direction: values[7],
      amount: values[8],
      balanceBefore: values[9],
      balanceAfter: values[10],
      traceId: values[11],
      title: values[12],
      message: values[13],
    });
    return [{ insertId: state.notifications.length, affectedRows: 1 }, []];
  }
  if (/^CREATE TABLE IF NOT EXISTS `Notification`/.test(normalized)) {
    return [{ affectedRows: 0 }, []];
  }
  if (/ElectronicReceipt/.test(normalized)) {
    if (/^SELECT/.test(normalized)) return [[], []];
    return [{ insertId: 1, affectedRows: 1 }, []];
  }

  throw new Error('Unhandled SQL in mock: ' + normalized);
}

(pool as any).query = async (sql: string, values: any[] = []) => handleSql(sql, values);
(pool as any).getConnection = async () => ({
  beginTransaction: async () => {},
  commit: async () => {},
  rollback: async () => {},
  release: () => {},
  query: async (sql: string, values: any[] = []) => handleSql(sql, values),
});

after(() => {
  (pool as any).query = originalQuery;
  (pool as any).getConnection = originalGetConnection;
});

test('deposit and withdraw work for both CHECKING and SAVINGS and update SavingsAccount + BalanceFluctuation', async () => {
  resetState();

  const depKey = crypto.randomUUID();
  const depOtp = seedOtpForIntent({
    operation: 'DEPOSIT',
    accountNumber: '190020010001',
    amount: 5_000_000,
    idempotencyKey: depKey,
  });
  const depRes = await depositOrWithdraw({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    accountNumber: '190020010001',
    amount: 5_000_000,
    mode: 'DEPOSIT',
    idempotencyKey: depKey,
    otpCode: depOtp,
  });
  assert.equal(depRes.idempotentReplay, false);
  assert.equal(state.accounts[1].availableBalance, 125_000_000);
  assert.equal(state.savings[0].depositDate, '2026-12-04');
  assert.equal(state.fluctuations.length, 1);
  assert.equal(state.fluctuations[0].changeAmount, 5_000_000);

  const wdrKey = crypto.randomUUID();
  const wdrOtp = seedOtpForIntent({
    operation: 'WITHDRAW',
    accountNumber: '190020010001',
    amount: 2_000_000,
    idempotencyKey: wdrKey,
  });
  await depositOrWithdraw({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    accountNumber: '190020010001',
    amount: 2_000_000,
    mode: 'WITHDRAW',
    idempotencyKey: wdrKey,
    otpCode: wdrOtp,
  });
  assert.equal(state.accounts[1].availableBalance, 123_000_000);
  assert.equal(state.fluctuations.length, 2);
});

test('internal transfer works between SAVINGS and CHECKING and rejects MORTGAGE destination', async () => {
  resetState();

  const key = crypto.randomUUID();
  const otp = seedOtpForIntent({
    operation: 'INTERNAL',
    fromAccountNumber: '190020010001',
    toAccountNumber: '52400028',
    amount: 4_000_000,
    content: 'Rut tiet kiem ve TK chinh',
    idempotencyKey: key,
  });
  const res = await internalTransfer({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    fromAccountNumber: '190020010001',
    toAccountNumber: '52400028',
    amount: 4_000_000,
    content: 'Rut tiet kiem ve TK chinh',
    idempotencyKey: key,
    otpCode: otp,
  });
  assert.equal(res.idempotentReplay, false);
  assert.equal(state.accounts[1].availableBalance, 116_000_000);
  assert.equal(state.accounts[0].availableBalance, 34_000_000);
  assert.equal(state.fluctuations.length, 2);
  assert.equal(state.notifications.length, 2);
  assert.equal(state.notifications[0].accountType, 'SAVINGS');
  assert.equal(state.notifications[0].direction, 'DEBIT');
  assert.equal(state.notifications[1].accountType, 'CHECKING');
  assert.equal(state.notifications[1].direction, 'CREDIT');
  assert.equal(state.notifications[0].ownerName, 'Nguyen Trong Phuc');

  const badKey = crypto.randomUUID();
  const badOtp = seedOtpForIntent({
    operation: 'INTERNAL',
    fromAccountNumber: '52400028',
    toAccountNumber: '190030010001',
    amount: 1_000_000,
    content: 'Chuyen nham vao khoan vay',
    idempotencyKey: badKey,
  });
  await assert.rejects(
    () =>
      internalTransfer({
        userId: USER_ID,
        customerId: CUSTOMER_ID,
        fromAccountNumber: '52400028',
        toAccountNumber: '190030010001',
        amount: 1_000_000,
        content: 'Chuyen nham vao khoan vay',
        idempotencyKey: badKey,
        otpCode: badOtp,
      }),
    (err: any) => err.code === 'INVALID_DEST_ACCOUNT_TYPE',
  );
});

test('payMortgageInstallment updates source balance, MortgageLoan, BankAccount, RepaymentSchedule, Transaction and BalanceFluctuation', async () => {
  resetState();

  // Skipping period 2 to pay period 3 must be rejected
  const skipKey = crypto.randomUUID();
  const skipOtp = seedOtpForIntent({
    operation: 'MORTGAGE_PAYMENT',
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 3,
    amount: 9_300_000,
    idempotencyKey: skipKey,
  });
  await assert.rejects(
    () =>
      payMortgageInstallment({
        userId: USER_ID,
        customerId: CUSTOMER_ID,
        fromAccountNumber: '52400028',
        loanId: 1,
        periodNo: 3,
        amount: 9_300_000,
        idempotencyKey: skipKey,
        otpCode: skipOtp,
      }),
    (err: any) => err.code === 'EARLIER_PERIOD_UNPAID',
  );

  // Paying period 2 succeeds and updates all linked tables
  const payKey = crypto.randomUUID();
  const payOtp = seedOtpForIntent({
    operation: 'MORTGAGE_PAYMENT',
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 2,
    amount: 9_400_000,
    idempotencyKey: payKey,
  });
  const payRes = await payMortgageInstallment({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 2,
    amount: 9_400_000,
    idempotencyKey: payKey,
    otpCode: payOtp,
  });
  assert.equal(payRes.idempotentReplay, false);
  assert.equal(state.accounts[0].availableBalance, 20_600_000);
  assert.equal(state.loans[0].remainingPrincipal, 842_000_000);
  assert.equal(state.accounts[2].currentBalance, 842_000_000);
  assert.equal(state.schedules[1].status, 'PAID');
  assert.ok(state.schedules[1].paidAt !== null);
  assert.equal(state.transactions.length, 1);
  assert.equal(state.transactions[0].type, 'MORTGAGE_PAYMENT');
  assert.equal(state.fluctuations.length, 2);

  // Idempotent replay returns same transaction without double debiting
  const replay = await payMortgageInstallment({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 2,
    amount: 9_400_000,
    idempotencyKey: payKey,
    otpCode: payOtp,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(state.accounts[0].availableBalance, 20_600_000);

  // Paying the last pending period (period 3) must automatically create period 4 in RepaymentSchedule
  const pay3Key = crypto.randomUUID();
  const pay3Otp = seedOtpForIntent({
    operation: 'MORTGAGE_PAYMENT',
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 3,
    amount: 9_300_000,
    idempotencyKey: pay3Key,
  });
  await payMortgageInstallment({
    userId: USER_ID,
    customerId: CUSTOMER_ID,
    fromAccountNumber: '52400028',
    loanId: 1,
    periodNo: 3,
    amount: 9_300_000,
    idempotencyKey: pay3Key,
    otpCode: pay3Otp,
  });
  const period4 = state.schedules.find((s) => s.loanId === 1 && s.periodNo === 4);
  assert.ok(period4, 'Period 4 must be generated in RepaymentSchedule after paying period 3');
  assert.equal(period4.status, 'PENDING');
  assert.equal(period4.dueDate, '2027-01-15');
  assert.equal(period4.principalAmount, 8_333_333);
  assert.equal(period4.ownerName, 'Nguyen Trong Phuc');
});
