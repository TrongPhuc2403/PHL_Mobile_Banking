<<<<<<< HEAD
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
=======
import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../config/env';

let cachedTransporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      auth: {
        user: env.smtp.user,
        pass: env.smtp.pass,
      },
    });
  }
  return cachedTransporter;
}

export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 1) return trimmed;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***${domain}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveOtpPurposeLabel(otpType: string): string {
  if (otpType === 'FORGOT_PASSWORD') return 'Khôi phục mật khẩu đăng nhập';
  if (otpType === 'CHANGE_PASSWORD') return 'Xác thực đổi mật khẩu tài khoản';
  if (otpType.startsWith('EKYC_ENROLL:')) return 'Đăng ký sinh trắc học khuôn mặt eKYC';
  if (otpType.startsWith('TX:INTERNAL_TRANSFER')) return 'Xác thực chuyển tiền nội bộ PHL Bank';
  if (otpType.startsWith('TX:INTERBANK_TRANSFER')) return 'Xác thực chuyển tiền liên ngân hàng';
  if (otpType.startsWith('TX:UTILITY_PAYMENT')) return 'Xác thực thanh toán hóa đơn tiện ích';
  if (otpType.startsWith('TX:GATEWAY_PAYMENT')) return 'Xác thực thanh toán qua cổng thanh toán';
  if (otpType.startsWith('TX:MORTGAGE_PAYMENT')) return 'Xác thực thanh toán kỳ vay thế chấp';
  if (otpType.startsWith('TX:')) return 'Xác thực giao dịch tài chính';
  return 'Xác thực bảo mật tài khoản';
}

function buildOtpEmailHtml(params: {
  recipientName: string;
  otpCode: string;
  purposeLabel: string;
  expiresMinutes: number;
}): string {
  const safeName = escapeHtml(params.recipientName || 'Quý khách');
  const safePurpose = escapeHtml(params.purposeLabel);
  const safeOtp = escapeHtml(params.otpCode);

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mã xác thực OTP - PHL Mobile Banking</title>
</head>
<body style="margin:0;padding:0;background-color:#F2F5F9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#10203A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F2F5F9;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #DCE3EE;box-shadow:0 8px 24px rgba(10,22,40,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#0A1628 0%,#13294B 100%);padding:28px 32px;text-align:left;border-bottom:3px solid #C8A24D;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#E2C478;font-weight:700;margin-bottom:6px;">
                      PHL PRIVATE &amp; DIGITAL BANKING
                    </div>
                    <div style="font-size:22px;font-weight:700;color:#FFFFFF;line-height:1.3;">
                      Mã Xác Thực Bảo Mật OTP
                    </div>
                  </td>
                  <td align="right" valign="middle">
                    <div style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:rgba(200,162,77,0.16);border:1px solid #C8A24D;color:#F3D999;font-size:12px;font-weight:700;">
                      BẢO MẬT 2 LỚP
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px 32px 24px 32px;">
              <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#1E2E4A;">
                Kính gửi <strong>${safeName}</strong>,
              </p>
              <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#475873;">
                Hệ thống <strong>PHL Mobile Banking</strong> vừa nhận được yêu cầu cho tác vụ:
              </p>

              <div style="background-color:#F7F9FC;border-left:4px solid #C8A24D;border-radius:8px;padding:12px 16px;margin-bottom:24px;">
                <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.8px;color:#6A7B94;font-weight:600;margin-bottom:4px;">
                  Nội dung yêu cầu
                </div>
                <div style="font-size:15px;font-weight:700;color:#0A1628;">
                  ${safePurpose}
                </div>
              </div>

              <!-- OTP Box -->
              <div style="text-align:center;background-color:#0A1628;border-radius:14px;padding:24px 16px;margin-bottom:22px;border:1px solid #1E3557;">
                <div style="font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:#C8A24D;font-weight:700;margin-bottom:10px;">
                  MÃ XÁC THỰC CỦA BẠN
                </div>
                <div style="font-family:'Courier New',Courier,monospace;font-size:36px;font-weight:800;letter-spacing:10px;color:#FFFFFF;padding-left:10px;line-height:1.2;">
                  ${safeOtp}
                </div>
                <div style="margin-top:12px;font-size:12px;color:#B8C7DE;">
                  Có hiệu lực trong <strong style="color:#F3D999;">${params.expiresMinutes} phút</strong> · Nhập sai tối đa 3 lần
                </div>
              </div>

              <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#475873;">
                Vui lòng nhập chính xác mã gồm 6 chữ số trên vào ứng dụng <strong>PHL Mobile Banking</strong> để hoàn tất xác nhận.
              </p>

              <!-- Security Warning -->
              <div style="background-color:#FFF8EB;border:1px solid #F2D699;border-radius:10px;padding:14px 16px;">
                <div style="font-size:13px;font-weight:700;color:#8A5A00;margin-bottom:4px;">
                  Lưu ý an toàn bảo mật
                </div>
                <div style="font-size:12.5px;line-height:1.55;color:#7A540E;">
                  • Tuyệt đối <strong>không chia sẻ</strong> mã OTP này cho bất kỳ ai, kể cả nhân viên ngân hàng.<br />
                  • Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email và đổi mật khẩu ngay lập tức.
                </div>
              </div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#F7F9FC;padding:18px 32px;border-top:1px solid #E5EBF3;text-align:center;">
              <div style="font-size:12px;font-weight:600;color:#334766;">
                PHL Mobile Banking · Hệ thống Ngân hàng Số
              </div>
              <div style="font-size:11px;color:#7D8DA6;margin-top:4px;">
                Email được gửi tự động từ hệ thống bảo mật. Vui lòng không trả lời email này.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
>>>>>>> 2397a92976c010551e21fc6f1d0224e368ca9ee0
</body>
</html>`;
}

<<<<<<< HEAD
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
=======
export async function sendOtpEmail(params: {
  toEmail: string;
  recipientName: string;
  otpCode: string;
  otpType: string;
  expiresMinutes: number;
}): Promise<void> {
  const purposeLabel = resolveOtpPurposeLabel(params.otpType);
  const subject = `[PHL Bank] Mã OTP xác thực: ${params.otpCode} (${purposeLabel})`;
  const text = [
    `Kinh gui ${params.recipientName || 'Quy khach'},`,
    '',
    `Ma xac thuc OTP cho tac vu "${purposeLabel}" cua ban la: ${params.otpCode}`,
    `Ma co hieu luc trong ${params.expiresMinutes} phut (nhap sai toi da 3 lan).`,
    '',
    'Khong chia se ma OTP nay cho bat ky ai. Neu ban khong thuc hien yeu cau nay, vui long bo qua email va doi mat khau ngay.',
    '',
    'Tran trong,',
    'PHL Mobile Banking',
  ].join('\n');

  const html = buildOtpEmailHtml({
    recipientName: params.recipientName,
    otpCode: params.otpCode,
    purposeLabel,
    expiresMinutes: params.expiresMinutes,
  });

  await getTransporter().sendMail({
    from: `"${env.smtp.fromName}" <${env.smtp.fromEmail}>`,
    to: params.toEmail,
    subject,
    text,
    html,
  });
>>>>>>> 2397a92976c010551e21fc6f1d0224e368ca9ee0
}
