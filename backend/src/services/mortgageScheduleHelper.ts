import { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

export interface MortgageScheduleLoanInput {
  id: number;
  loanAmount: number;
  remainingPrincipal: number;
  interestRate: number;
  termMonths: number;
  repaymentCycle: string;
  ownerName?: string | null;
}

export interface RepaymentScheduleRecord extends RowDataPacket {
  id: number;
  loanId: number;
  periodNo: number;
  dueDate: Date | string;
  principalAmount: number;
  interestAmount: number;
  totalAmount: number;
  status: string;
  paidAt: Date | string | null;
}

type QueryExecutor = Pick<Pool, 'query'> | Pick<PoolConnection, 'query'>;

function cycleMonths(repaymentCycle: string): number {
  const normalized = String(repaymentCycle || 'MONTHLY').toUpperCase();
  if (normalized === 'QUARTERLY') return 3;
  if (normalized === 'YEARLY' || normalized === 'ANNUAL') return 12;
  return 1;
}

function addMonthsIsoDate(baseDate: Date | string, monthsToAdd: number): string {
  let year: number;
  let monthZeroBased: number;
  let day: number;

  if (baseDate instanceof Date) {
    year = baseDate.getFullYear();
    monthZeroBased = baseDate.getMonth();
    day = baseDate.getDate();
  } else {
    const match = String(baseDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      year = Number(match[1]);
      monthZeroBased = Number(match[2]) - 1;
      day = Number(match[3]);
    } else {
      const parsed = new Date(baseDate);
      year = parsed.getFullYear();
      monthZeroBased = parsed.getMonth();
      day = parsed.getDate();
    }
  }

  const targetMonthIndex = monthZeroBased + monthsToAdd;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const maxDayInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const targetDay = Math.min(day, maxDayInMonth);

  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(targetDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

/**
 * Ensures a mortgage loan with remaining principal has a next PENDING period in RepaymentSchedule.
 * Persists the generated row in MySQL so it can be queried and paid in subsequent cycles.
 */
export async function ensureNextRepaymentSchedule(
  executor: QueryExecutor,
  loan: MortgageScheduleLoanInput,
): Promise<boolean> {
  const remainingPrincipal = Number(loan.remainingPrincipal);
  const termMonths = Math.max(1, Number(loan.termMonths) || 1);
  if (remainingPrincipal <= 0) {
    return false;
  }

  const [schedules] = await executor.query<RepaymentScheduleRecord[]>(
    'SELECT * FROM RepaymentSchedule WHERE loanId = ? ORDER BY periodNo ASC',
    [loan.id],
  );

  if (schedules.some((row) => row.status !== 'PAID')) {
    return false;
  }

  const lastSchedule = schedules[schedules.length - 1];
  const nextPeriodNo = lastSchedule ? Number(lastSchedule.periodNo) + 1 : 1;
  if (nextPeriodNo > termMonths) {
    return false;
  }

  const months = cycleMonths(loan.repaymentCycle);
  const nextDueDate = lastSchedule
    ? addMonthsIsoDate(lastSchedule.dueDate, months)
    : addMonthsIsoDate(new Date(), months);

  const standardPrincipal = Math.floor(Number(loan.loanAmount) / termMonths);
  const nextPrincipal =
    nextPeriodNo >= termMonths || remainingPrincipal <= standardPrincipal || standardPrincipal <= 0
      ? remainingPrincipal
      : Math.min(remainingPrincipal, standardPrincipal);

  const periodsPerYear = 12 / months;
  const nextInterest = Math.round(
    (remainingPrincipal * (Number(loan.interestRate) / 100)) / periodsPerYear,
  );
  const nextTotal = nextPrincipal + nextInterest;

  const ownerName = loan.ownerName ? String(loan.ownerName).trim() : null;
  if (ownerName) {
    try {
      const [insertWithOwner] = await executor.query<ResultSetHeader>(
        `INSERT IGNORE INTO RepaymentSchedule
         (loanId, ownerName, periodNo, dueDate, principalAmount, interestAmount, totalAmount, status, paidAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL)`,
        [loan.id, ownerName, nextPeriodNo, nextDueDate, nextPrincipal, nextInterest, nextTotal],
      );
      return insertWithOwner.affectedRows > 0;
    } catch (error: any) {
      if (error?.code !== 'ER_BAD_FIELD_ERROR') {
        throw error;
      }
    }
  }

  const [insertResult] = await executor.query<ResultSetHeader>(
    `INSERT IGNORE INTO RepaymentSchedule
     (loanId, periodNo, dueDate, principalAmount, interestAmount, totalAmount, status, paidAt)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', NULL)`,
    [loan.id, nextPeriodNo, nextDueDate, nextPrincipal, nextInterest, nextTotal],
  );

  return insertResult.affectedRows > 0;
}
