import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { AppError } from '../utils/errors';

export type CardNetwork = 'VISA' | 'MASTERCARD';

interface VirtualCardRow extends RowDataPacket {
  id: number;
  customerId: number;
  bankAccountId: number;
  cardNumber: string;
  cardHolderName: string;
  cardNetwork: CardNetwork;
  expiryMonth: number;
  expiryYear: number;
  cvc: string;
  status: string;
  createdAt: string;
  accountNumber: string;
  accountType: string;
  availableBalance: number;
  accountStatus: string;
}

function luhnCheckDigit(prefix15: string): string {
  let sum = 0;
  for (let i = 0; i < prefix15.length; i++) {
    let digit = Number(prefix15[prefix15.length - 1 - i]);
    if (i % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return String((10 - (sum % 10)) % 10);
}

function generateCardNumber(network: CardNetwork): string {
  const bin = network === 'MASTERCARD' ? '542188' : '453920';
  let body = bin;
  for (let i = 0; i < 9; i++) {
    body += String(crypto.randomInt(0, 10));
  }
  return body + luhnCheckDigit(body);
}

function generateCvc(): string {
  return String(crypto.randomInt(100, 1000));
}

function removeAccentsUpper(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .trim();
}

export async function listCustomerCards(customerId: number) {
  const [rows] = await pool.query<VirtualCardRow[]>(
    `SELECT vc.*, ba.accountNumber, ba.accountType, ba.availableBalance, ba.status AS accountStatus
     FROM VirtualCard vc
     JOIN BankAccount ba ON ba.id = vc.bankAccountId
     WHERE vc.customerId = ?
     ORDER BY vc.id DESC`,
    [customerId],
  );
  return rows;
}

export async function issueVirtualCard(params: {
  customerId: number;
  accountNumber: string;
  cardNetwork: CardNetwork;
  cardHolderName?: string;
}) {
  const [accRows] = await pool.query<RowDataPacket[]>(
    `SELECT ba.id, ba.accountNumber, ba.accountType, ba.status, cp.fullName
     FROM BankAccount ba
     JOIN CustomerProfile cp ON cp.id = ba.customerId
     WHERE ba.customerId = ? AND ba.accountNumber = ? LIMIT 1`,
    [params.customerId, params.accountNumber.trim()],
  );
  const acc = accRows[0];
  if (!acc || acc.status !== 'ACTIVE') {
    throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Tài khoản liên kết không tồn tại hoặc đang bị khóa.');
  }
  if (acc.accountType !== 'CHECKING' && acc.accountType !== 'SAVINGS') {
    throw new AppError(
      400,
      'INVALID_ACCOUNT_TYPE',
      'Thẻ phi vật lý chỉ liên kết được với Tài khoản Thanh toán hoặc Tiết kiệm.',
    );
  }

  const cardNumber = generateCardNumber(params.cardNetwork);
  const cvc = generateCvc();
  const now = new Date();
  const expiryMonth = now.getMonth() + 1;
  const expiryYear = now.getFullYear() + 5;
  const holderName = removeAccentsUpper(params.cardHolderName || String(acc.fullName || 'PHL MEMBER'));

  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO VirtualCard
     (customerId, bankAccountId, cardNumber, cardHolderName, cardNetwork, expiryMonth, expiryYear, cvc, status, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', NOW())`,
    [
      params.customerId,
      acc.id,
      cardNumber,
      holderName,
      params.cardNetwork,
      expiryMonth,
      expiryYear,
      cvc,
    ],
  );

  const [created] = await pool.query<VirtualCardRow[]>(
    `SELECT vc.*, ba.accountNumber, ba.accountType, ba.availableBalance, ba.status AS accountStatus
     FROM VirtualCard vc
     JOIN BankAccount ba ON ba.id = vc.bankAccountId
     WHERE vc.id = ? LIMIT 1`,
    [result.insertId],
  );
  return created[0];
}

export async function updateCardStatus(
  customerId: number,
  cardId: number,
  status: 'ACTIVE' | 'LOCKED',
) {
  const [result] = await pool.query<ResultSetHeader>(
    'UPDATE VirtualCard SET status = ? WHERE id = ? AND customerId = ?',
    [status, cardId, customerId],
  );
  if (result.affectedRows !== 1) {
    throw new AppError(404, 'CARD_NOT_FOUND', 'Không tìm thấy thẻ phi vật lý.');
  }
  const [rows] = await pool.query<VirtualCardRow[]>(
    `SELECT vc.*, ba.accountNumber, ba.accountType, ba.availableBalance, ba.status AS accountStatus
     FROM VirtualCard vc
     JOIN BankAccount ba ON ba.id = vc.bankAccountId
     WHERE vc.id = ? LIMIT 1`,
    [cardId],
  );
  return rows[0];
}
