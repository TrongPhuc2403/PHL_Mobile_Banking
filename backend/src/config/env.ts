import dotenv from 'dotenv';

dotenv.config();

export const env = {
  port: Number(process.env.PORT || 8080),
  nodeEnv: process.env.NODE_ENV || 'development',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'phl_mobile_banking',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || 'phl_dev_access_secret_key_min_32_characters',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'phl_dev_refresh_secret_key_min_32_characters',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  },
  security: {
    ekycThresholdVnd: Number(process.env.EKYC_THRESHOLD_VND || 10_000_000),
    otpExpiresMinutes: Number(process.env.OTP_EXPIRES_MINUTES || 2),
    maxLoginAttempts: Number(process.env.MAX_LOGIN_ATTEMPTS || 5),
    lockoutMinutes: Number(process.env.LOCKOUT_MINUTES || 15),
  },
  integrations: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiBaseUrl: (
      process.env.GEMINI_BASE_URL ||
      ((process.env.GEMINI_API_KEY || '').startsWith('AIza')
        ? 'https://generativelanguage.googleapis.com'
        : 'https://api.vexonshop.shop')
    ).replace(/\/+$/, ''),
    geminiModel:
      process.env.GEMINI_MODEL ||
      ((process.env.GEMINI_API_KEY || '').startsWith('AIza')
        ? 'gemini-2.5-flash'
        : 'gemini-4-hydrogen'),
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  },
  smtp: {
    enabled:
      process.env.NODE_ENV !== 'test' &&
      process.env.OTP_EMAIL_ENABLED !== 'false' &&
      Boolean(process.env.SMTP_USER && process.env.SMTP_PASS),
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURE !== 'false',
    user: process.env.SMTP_USER || '',
    pass: (process.env.SMTP_PASS || '').replace(/\s+/g, ''),
    fromName: process.env.SMTP_FROM_NAME || 'PHL Mobile Banking',
    fromEmail: process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER || '',
    from:
      process.env.SMTP_FROM ||
      (process.env.SMTP_USER
        ? `"${process.env.SMTP_FROM_NAME || 'PHL Mobile Banking'}" <${process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER}>`
        : 'no-reply@phlbank.tdtu.edu.vn'),
  },
};
