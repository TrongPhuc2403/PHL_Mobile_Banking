import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import { AuthTokenPayload, UserRole } from '../types/auth';
import { AppError } from '../utils/errors';
import { isUserTokenRevoked, revokeAllTokens } from '../middleware/authMiddleware';
import { issueOtp, verifyOtp } from './otpService';

interface UserRow extends RowDataPacket {
  id: number;
  username: string;
  passwordHash: string;
  role: UserRole;
  status: string;
  failedAttempts: number;
  lockedUntil: Date | null;
}

interface ProfileRow extends RowDataPacket {
  id: number;
  fullName: string;
  email: string | null;
  phone: string | null;
  address?: string | null;
  cifNumber?: string;
  eKYCStatus?: string;
  employeeCode?: string;
  position?: string | null;
}

function signTokens(payload: AuthTokenPayload) {
  const accessToken = jwt.sign(payload, env.jwt.accessSecret, {
    expiresIn: env.jwt.accessExpiresIn as SignOptions['expiresIn'],
  });
  const refreshToken = jwt.sign(payload, env.jwt.refreshSecret, {
    expiresIn: env.jwt.refreshExpiresIn as SignOptions['expiresIn'],
  });
  return { accessToken, refreshToken };
}

export async function login(username: string, password: string) {
  const [users] = await pool.query<UserRow[]>(
    'SELECT * FROM UserAccount WHERE username = ? LIMIT 1',
    [username.trim()],
  );

  const user = users[0];
  if (!user) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Tên đăng nhập hoặc mật khẩu không đúng');
  }

  if (user.status !== 'ACTIVE') {
    throw new AppError(403, 'ACCOUNT_INACTIVE', 'Tài khoản hiện đang bị khóa hoặc tạm ngưng');
  }

  if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
    throw new AppError(
      423,
      'ACCOUNT_LOCKED',
      'Tài khoản tạm khóa do đăng nhập sai nhiều lần. Vui lòng thử lại sau.',
    );
  }

  const matched = await bcrypt.compare(password, user.passwordHash);
  if (!matched) {
    const nextAttempts = user.failedAttempts + 1;
    if (nextAttempts >= env.security.maxLoginAttempts) {
      await pool.query(
        'UPDATE UserAccount SET failedAttempts = ?, lockedUntil = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?',
        [nextAttempts, env.security.lockoutMinutes, user.id],
      );
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        `Bạn đã nhập sai quá ${env.security.maxLoginAttempts} lần. Tài khoản bị khóa ${env.security.lockoutMinutes} phút.`,
      );
    }

    await pool.query('UPDATE UserAccount SET failedAttempts = ? WHERE id = ?', [
      nextAttempts,
      user.id,
    ]);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Tên đăng nhập hoặc mật khẩu không đúng');
  }

  if (user.failedAttempts > 0 || user.lockedUntil) {
    await pool.query('UPDATE UserAccount SET failedAttempts = 0, lockedUntil = NULL WHERE id = ?', [
      user.id,
    ]);
  }

  const profile = await getProfileByUserId(user.id, user.role);
  const payload: AuthTokenPayload = {
    userId: user.id,
    username: user.username,
    role: user.role,
    profileId: profile.id,
  };

  return {
    ...signTokens(payload),
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      profile,
    },
  };
}

export async function refreshSession(refreshToken: string) {
  try {
    const decoded = jwt.verify(refreshToken, env.jwt.refreshSecret) as AuthTokenPayload & {
      iat?: number;
    };
    if (isUserTokenRevoked(decoded.userId, decoded.iat)) {
      throw new AppError(401, 'TOKEN_REVOKED', 'Phiên đăng nhập đã kết thúc');
    }
    const payload: AuthTokenPayload = {
      userId: decoded.userId,
      username: decoded.username,
      role: decoded.role,
      profileId: decoded.profileId,
    };
    return signTokens(payload);
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token không hợp lệ hoặc đã hết hạn');
  }
}

export async function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
  otpCode: string,
) {
  await verifyOtp(userId, otpCode, 'CHANGE_PASSWORD');

  const [users] = await pool.query<UserRow[]>('SELECT * FROM UserAccount WHERE id = ? LIMIT 1', [
    userId,
  ]);
  const user = users[0];
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  }

  const matched = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!matched) {
    throw new AppError(400, 'WRONG_PASSWORD', 'Mật khẩu hiện tại không chính xác');
  }

  const nextHash = await bcrypt.hash(newPassword, 10);
  await pool.query('UPDATE UserAccount SET passwordHash = ? WHERE id = ?', [nextHash, userId]);

  await pool.query(
    `INSERT INTO AuditLog (actorId, actorRole, action, entityName, entityId, oldValue, newValue, timestamp)
     VALUES (?, ?, 'CHANGE_PASSWORD', 'UserAccount', ?, NULL, '{"changed":true}', NOW())`,
    [userId, user.role, userId],
  );

  revokeAllTokens(userId);
}

export async function resetPasswordWithOtp(username: string, newPassword: string) {
  const [users] = await pool.query<UserRow[]>(
    'SELECT id FROM UserAccount WHERE username = ? AND role = ? LIMIT 1',
    [username.trim(), 'CUSTOMER'],
  );
  const user = users[0];
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản khách hàng');
  }

  const nextHash = await bcrypt.hash(newPassword, 10);
  await pool.query(
    'UPDATE UserAccount SET passwordHash = ?, failedAttempts = 0, lockedUntil = NULL WHERE id = ?',
    [nextHash, user.id],
  );

  await pool.query(
    `INSERT INTO AuditLog (actorId, actorRole, action, entityName, entityId, oldValue, newValue, timestamp)
     VALUES (?, 'CUSTOMER', 'RESET_PASSWORD_VIA_OTP', 'UserAccount', ?, NULL, '{"resetMethod":"OTP+CCCD"}', NOW())`,
    [user.id, user.id],
  );
}

export async function issueOtpByUsernameAndIdCard(
  username: string,
  idCardNumber: string,
  otpType: string,
) {
  const [rows] = await pool.query<UserRow[]>(
    `SELECT u.id, u.username, u.passwordHash, u.role, u.status, u.failedAttempts, u.lockedUntil
     FROM UserAccount u
     INNER JOIN CustomerProfile cp ON cp.userId = u.id
     WHERE u.username = ? AND cp.idCardNumber = ?
     LIMIT 1`,
    [username.trim(), idCardNumber.trim()],
  );

  const user = rows[0];
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Thông tin xác minh không khớp');
  }

  const otpData = await issueOtp(user.id, otpType);

  await pool.query(
    `INSERT INTO AuditLog (actorId, actorRole, action, entityName, entityId, oldValue, newValue, timestamp)
     VALUES (?, ?, 'FORGOT_PASSWORD_OTP_REQUEST', 'UserAccount', ?, NULL, ?, NOW())`,
    [user.id, user.role, user.id, JSON.stringify({ otpType, otpId: otpData.otpId })],
  );

  return otpData;
}

export async function getProfileByUserId(userId: number, role: UserRole): Promise<ProfileRow> {
  if (role === 'CUSTOMER') {
    const [rows] = await pool.query<ProfileRow[]>(
      `SELECT id, userId, cifNumber, fullName, idCardNumber, dob, phone, email, address,
        CASE WHEN eKYCStatus = 'VERIFIED' AND faceVector LIKE '{%OpenCV-SFace-v1%'
          THEN 'VERIFIED' ELSE 'PENDING' END AS eKYCStatus
        FROM CustomerProfile WHERE userId = ? LIMIT 1`,
      [userId],
    );
    if (!rows[0]) {
      throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ khách hàng');
    }
    return rows[0];
  }

  const [rows] = await pool.query<ProfileRow[]>(
    'SELECT id, userId, employeeCode, fullName, email, phone, branchId, position FROM OfficerProfile WHERE userId = ? LIMIT 1',
    [userId],
  );
  if (!rows[0]) {
    throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ nhân viên');
  }
  return rows[0];
}

export async function updateCustomerContact(
  userId: number,
  updates: { phone?: string; email?: string; address?: string },
) {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.phone !== undefined) {
    fields.push('phone = ?');
    values.push(updates.phone.trim());
  }
  if (updates.email !== undefined) {
    fields.push('email = ?');
    values.push(updates.email.trim());
  }
  if (updates.address !== undefined) {
    fields.push('address = ?');
    values.push(updates.address.trim());
  }

  if (fields.length === 0) {
    throw new AppError(400, 'NO_CHANGES', 'Không có thông tin nào cần cập nhật');
  }

  const oldProfile = await getProfileByUserId(userId, 'CUSTOMER');
  const oldContact = {
    phone: oldProfile.phone,
    email: oldProfile.email,
    address: oldProfile.address ?? null,
  };

  values.push(userId);
  await pool.query(`UPDATE CustomerProfile SET ${fields.join(', ')} WHERE userId = ?`, values);

  await pool.query(
    `INSERT INTO AuditLog (actorId, actorRole, action, entityName, entityId, oldValue, newValue, timestamp)
     VALUES (?, 'CUSTOMER', 'UPDATE_CONTACT_INFO', 'CustomerProfile', ?, ?, ?, NOW())`,
    [userId, oldProfile.id, JSON.stringify(oldContact), JSON.stringify(updates)],
  );

  return getProfileByUserId(userId, 'CUSTOMER');
}

export async function getPinStatus(userId: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT transactionPinHash, pinFailedAttempts, pinLockedUntil FROM UserAccount WHERE id = ? LIMIT 1',
    [userId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  }
  return {
    hasPin: Boolean(row.transactionPinHash),
    failedAttempts: Number(row.pinFailedAttempts ?? 0),
    lockedUntil: row.pinLockedUntil || null,
  };
}

export async function setupTransactionPin(params: {
  userId: number;
  currentPassword: string;
  newPin: string;
  currentPin?: string;
}) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, role, passwordHash, transactionPinHash FROM UserAccount WHERE id = ? LIMIT 1',
    [params.userId],
  );
  const user = rows[0];
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  }

  const passwordOk = await bcrypt.compare(params.currentPassword, String(user.passwordHash));
  if (!passwordOk) {
    throw new AppError(400, 'INVALID_PASSWORD', 'Mật khẩu đăng nhập hiện tại không chính xác');
  }

  if (user.transactionPinHash) {
    if (!params.currentPin) {
      throw new AppError(400, 'CURRENT_PIN_REQUIRED', 'Vui lòng nhập mã PIN hiện tại');
    }
    const pinOk = await bcrypt.compare(params.currentPin, String(user.transactionPinHash));
    if (!pinOk) {
      throw new AppError(400, 'PIN_INVALID', 'Mã PIN hiện tại không chính xác');
    }
  }

  const pinHash = await bcrypt.hash(params.newPin, 10);
  await pool.query(
    'UPDATE UserAccount SET transactionPinHash = ?, pinFailedAttempts = 0, pinLockedUntil = NULL WHERE id = ?',
    [pinHash, params.userId],
  );

  await pool.query(
    `INSERT INTO AuditLog (actorId, actorRole, action, entityName, entityId, oldValue, newValue, timestamp)
     VALUES (?, ?, 'SETUP_TRANSACTION_PIN', 'UserAccount', ?, NULL, '{"pinConfigured":true}', NOW())`,
    [params.userId, user.role, params.userId],
  );

  return { hasPin: true };
}

export async function verifyTransactionPin(userId: number, pin: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, transactionPinHash, pinFailedAttempts, pinLockedUntil FROM UserAccount WHERE id = ? LIMIT 1',
    [userId],
  );
  const user = rows[0];
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản');
  }
  if (!user.transactionPinHash) {
    throw new AppError(
      400,
      'PIN_NOT_SET',
      'Bạn chưa thiết lập mã PIN giao dịch. Vui lòng tạo mã PIN trước.',
    );
  }
  if (user.pinLockedUntil && new Date(user.pinLockedUntil) > new Date()) {
    throw new AppError(
      423,
      'PIN_LOCKED',
      'Mã PIN tạm khóa do nhập sai nhiều lần. Vui lòng thử lại sau 15 phút.',
    );
  }

  const matched = await bcrypt.compare(pin.trim(), String(user.transactionPinHash));
  if (!matched) {
    const attempts = Number(user.pinFailedAttempts ?? 0) + 1;
    if (attempts >= 5) {
      await pool.query(
        'UPDATE UserAccount SET pinFailedAttempts = ?, pinLockedUntil = DATE_ADD(NOW(), INTERVAL 15 MINUTE) WHERE id = ?',
        [attempts, userId],
      );
      throw new AppError(423, 'PIN_LOCKED', 'Nhập sai PIN 5 lần. Mã PIN tạm khóa 15 phút.');
    }
    await pool.query('UPDATE UserAccount SET pinFailedAttempts = ? WHERE id = ?', [
      attempts,
      userId,
    ]);
    throw new AppError(
      400,
      'PIN_INVALID',
      `Mã PIN không chính xác (còn ${5 - attempts} lần thử).`,
    );
  }

  if (Number(user.pinFailedAttempts ?? 0) > 0 || user.pinLockedUntil) {
    await pool.query(
      'UPDATE UserAccount SET pinFailedAttempts = 0, pinLockedUntil = NULL WHERE id = ?',
      [userId],
    );
  }
  return { verified: true };
}
