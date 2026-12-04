import nodemailer from 'nodemailer';
import { env } from '../config/env';

export interface ReceiptEmailPayload {
  to: string;
  customerName: string;
  receiptCode: string;
  traceId: string;
  title: string;
  category: string;
  amount: number;
  fee: number;
  totalAmount: number;
  fromAccountNumber?: string | null;
  toAccountNumber?: string | null;
  counterpartyName?: string | null;
  content?: string | null;
  createdAt: string;
}

export interface EmailSendResult {
  status: 'SENT' | 'SKIPPED' | 'FAILED';
  error?: string;
}

export interface OtpEmailPayload {
  to: string;
  customerName: string;
  otpCode: string;
  otpType: string;
  expiresMinutes: number;
}

function createTransporter() {
  return nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    auth: {
      user: env.smtp.user,
      pass: env.smtp.pass,
    },
  });
}

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} VNĐ`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildReceiptHtml(payload: ReceiptEmailPayload): string {
  const rows: Array<[string, string]> = [
    ['Mã biên lai', payload.receiptCode],
    ['Mã tham chiếu (Trace ID)', payload.traceId],
    ['Loại giao dịch', payload.title],
    ['Khách hàng', payload.customerName],
  ];
  if (payload.fromAccountNumber) {
    rows.push(['Tài khoản nguồn', payload.fromAccountNumber]);
  }
  if (payload.counterpartyName || payload.toAccountNumber) {
    const target = [payload.counterpartyName, payload.toAccountNumber].filter(Boolean).join(' · ');
    rows.push(['Đối tác / Đích', target]);
  }
  rows.push(['Số tiền gốc', formatVnd(payload.amount)]);
  rows.push(['Phí giao dịch', formatVnd(payload.fee)]);
  rows.push(['Tổng thanh toán', formatVnd(payload.totalAmount)]);
  if (payload.content) {
    rows.push(['Nội dung', payload.content]);
  }
  rows.push(['Thời gian ghi nhận', payload.createdAt]);
  rows.push(['Trạng thái', 'Thành công']);

  const tableRows = rows
    .map(
      ([k, v]) => `
        <tr>
          <td style="padding:10px 14px;border-bottom:1px solid #E5E9F2;color:#5A667A;font-size:13px;">${escapeHtml(k)}</td>
          <td style="padding:10px 14px;border-bottom:1px solid #E5E9F2;color:#0F1E3A;font-size:13px;font-weight:600;text-align:right;">${escapeHtml(v)}</td>
        </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6FA;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #DCE3F0;">
    <div style="background:#0F2347;padding:24px 28px;color:#FFFFFF;">
      <div style="font-size:11px;letter-spacing:1.6px;color:#E5C158;font-weight:700;">PHL PRIVATE BANKING · TDTU</div>
      <h2 style="margin:8px 0 4px;font-size:20px;">Biên lai giao dịch điện tử</h2>
      <div style="font-size:13px;color:#CBD5E1;">Cảm ơn Quý khách đã sử dụng dịch vụ PHL Mobile Banking</div>
    </div>
    <div style="padding:24px 28px;text-align:center;border-bottom:1px solid #E5E9F2;">
      <div style="font-size:12px;color:#64748B;text-transform:uppercase;">Tổng giá trị giao dịch</div>
      <div style="font-size:28px;font-weight:700;color:#0F2347;margin-top:6px;">${escapeHtml(formatVnd(payload.totalAmount))}</div>
      <div style="display:inline-block;margin-top:10px;padding:4px 12px;border-radius:999px;background:#E6F7EE;color:#0D7A43;font-size:12px;font-weight:700;">GIAO DỊCH THÀNH CÔNG</div>
    </div>
    <div style="padding:16px 20px;">
      <table style="width:100%;border-collapse:collapse;">
        ${tableRows}
      </table>
    </div>
    <div style="padding:16px 28px;background:#F8FAFC;color:#64748B;font-size:11px;line-height:1.5;">
      Email này được gửi tự động từ hệ thống PHL Mobile Banking. Quý khách có thể tra cứu lại biên lai bất cứ lúc nào trong mục Lịch sử giao dịch trên ứng dụng.
    </div>
  </div>
</body>
</html>`;
}

export async function sendReceiptEmail(payload: ReceiptEmailPayload): Promise<EmailSendResult> {
  if (!env.smtp.enabled) {
    console.info(
      `[EMAIL SKIPPED] SMTP chưa bật hoặc thiếu SMTP_USER/SMTP_PASS. Biên lai ${payload.receiptCode} (${payload.traceId}) -> ${payload.to}`,
    );
    return { status: 'SKIPPED', error: 'SMTP_NOT_CONFIGURED' };
  }

  try {
    const transporter = createTransporter();

    await transporter.sendMail({
      from: env.smtp.from,
      to: payload.to,
      subject: `[PHL Bank] Biên lai giao dịch ${payload.receiptCode} - ${formatVnd(payload.totalAmount)}`,
      html: buildReceiptHtml(payload),
    });

    return { status: 'SENT' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown SMTP error';
    console.error(`[EMAIL FAILED] ${payload.receiptCode} -> ${payload.to}: ${message}`);
    return { status: 'FAILED', error: message };
  }
}

function buildOtpHtml(payload: OtpEmailPayload): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6FA;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #DCE3F0;">
    <div style="background:#0F2347;padding:22px 26px;color:#FFFFFF;">
      <div style="font-size:11px;letter-spacing:1.6px;color:#E5C158;font-weight:700;">PHL PRIVATE BANKING · TDTU</div>
      <h2 style="margin:8px 0 4px;font-size:20px;">Mã xác thực OTP</h2>
      <div style="font-size:13px;color:#CBD5E1;">Xin chào ${escapeHtml(payload.customerName)}</div>
    </div>
    <div style="padding:26px;text-align:center;">
      <div style="font-size:13px;color:#475569;">Mã OTP xác nhận thao tác (${escapeHtml(payload.otpType)}) của Quý khách là:</div>
      <div style="margin:18px auto;display:inline-block;padding:14px 28px;border-radius:10px;background:#F1F5F9;border:1px dashed #0F2347;font-size:32px;font-weight:800;letter-spacing:6px;color:#0F2347;">${escapeHtml(payload.otpCode)}</div>
      <div style="font-size:12px;color:#64748B;">Mã có hiệu lực trong <strong>${payload.expiresMinutes} phút</strong>. Tuyệt đối không chia sẻ mã này cho bất kỳ ai.</div>
    </div>
  </div>
</body>
</html>`;
}

export async function sendOtpEmail(payload: OtpEmailPayload): Promise<EmailSendResult> {
  if (!env.smtp.enabled) {
    return { status: 'SKIPPED', error: 'SMTP_NOT_CONFIGURED' };
  }

  try {
    const transporter = createTransporter();
    await transporter.sendMail({
      from: env.smtp.from,
      to: payload.to,
      subject: `[PHL Bank] Mã OTP xác thực: ${payload.otpCode}`,
      html: buildOtpHtml(payload),
    });
    return { status: 'SENT' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown SMTP error';
    console.error(`[OTP EMAIL FAILED] -> ${payload.to}: ${message}`);
    return { status: 'FAILED', error: message };
  }
}
