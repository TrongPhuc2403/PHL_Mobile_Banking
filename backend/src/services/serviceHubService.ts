import http from 'http';
import https from 'https';
import { RowDataPacket } from 'mysql2';
import { pool } from '../config/db';
import { env } from '../config/env';
import { listCustomerNotifications, markNotificationRead } from './notificationService';

function postJsonRequest(
  targetUrl: string,
  headers: Record<string, string>,
  payload: unknown,
  rejectUnauthorized = true,
): Promise<{ status: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const body = JSON.stringify(payload);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': String(Buffer.byteLength(body)),
        },
        ...(parsed.protocol === 'https:' ? { rejectUnauthorized } : {}),
        timeout: 20000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk.toString();
        });
        res.on('end', () => {
          resolve({ status: res.statusCode || 500, bodyText: data });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('AI request timed out'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function postJsonWithTlsFallback(
  targetUrl: string,
  headers: Record<string, string>,
  payload: unknown,
): Promise<{ status: number; bodyText: string }> {
  try {
    return await postJsonRequest(targetUrl, headers, payload, true);
  } catch (err: any) {
    const code = err?.code;
    if (
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
      code === 'SELF_SIGNED_CERT_IN_CHAIN'
    ) {
      return await postJsonRequest(targetUrl, headers, payload, false);
    }
    throw err;
  }
}

interface BranchRow extends RowDataPacket {
  id: number;
  branchName: string;
  address: string;
  latitude: number;
  longitude: number;
  isMockData: number;
  phone: string | null;
}

export async function getCustomerNotifications(customerId: number) {
  const [fluctuations] = await pool.query<RowDataPacket[]>(
    `SELECT bf.id, bf.changeAmount, bf.balanceAfter, bf.type, bf.timestamp,
            ba.accountNumber, t.traceId, t.content
     FROM BalanceFluctuation bf
     JOIN BankAccount ba ON ba.id = bf.bankAccountId
     JOIN Transaction t ON t.id = bf.transactionId
     WHERE ba.customerId = ?
     ORDER BY bf.timestamp DESC
     LIMIT 20`,
    [customerId],
  );

  const [dbPolicyAlerts] = await pool.query<RowDataPacket[]>(
    `SELECT id, category, title, message, isRead, publishedAt
     FROM PolicyNotification
     WHERE customerId = ?
     ORDER BY publishedAt DESC
     LIMIT 10`,
    [customerId],
  );

  const hardcodedPolicyAlerts = [
    {
      id: 'POL-2026-01',
      category: 'POLICY',
      title: 'Quy định xác thực sinh trắc học eKYC',
      message: 'Các giao dịch từ 10.000.000 VNĐ trở lên yêu cầu xác minh khuôn mặt trước bước OTP.',
      publishedAt: '2026-11-01T08:00:00+07:00',
    },
    {
      id: 'POL-2026-02',
      category: 'POLICY',
      title: 'Miễn phí chuyển khoản nhanh Napas 24/7 từ 500.000 VNĐ',
      message: 'Áp dụng cho tất cả tài khoản thanh toán cá nhân tại PHL Bank.',
      publishedAt: '2026-11-10T09:00:00+07:00',
    },
  ];

  const policyAlerts = dbPolicyAlerts.length > 0 ? dbPolicyAlerts : hardcodedPolicyAlerts;
  const notifications = await listCustomerNotifications(customerId, 50);

  return {
    balanceAlerts: fluctuations,
    policyAlerts,
    notifications,
  };
}

export async function markCustomerNotificationRead(customerId: number, notificationId: number) {
  return markNotificationRead(customerId, notificationId);
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function findBranchesWithWalkingRoute(userLat?: number, userLng?: number) {
  const [branches] = await pool.query<BranchRow[]>('SELECT * FROM BranchLocation ORDER BY id ASC');

  if (userLat === undefined || userLng === undefined) {
    return { branches, nearest: branches[0] || null, walkingRoute: null };
  }

  const enriched = branches
    .map((b) => {
      const distanceMeters = Math.round(
        haversineMeters(userLat, userLng, Number(b.latitude), Number(b.longitude)),
      );
      return {
        ...b,
        distanceMeters,
        estimatedWalkMinutes: Math.max(1, Math.round(distanceMeters / 80)), // ~4.8 km/h
        googleMapsUrl: `https://www.google.com/maps/dir/?api=1&origin=${userLat},${userLng}&destination=${b.latitude},${b.longitude}&travelmode=walking`,
      };
    })
    .sort((a, b) => a.distanceMeters - b.distanceMeters);

  const nearest = enriched[0] || null;
  const walkingRoute = nearest
    ? {
        mode: 'WALKING',
        algorithm: 'HAVERSINE_SIMULATED',
        note: 'Khoảng cách ước tính theo đường thẳng. Thời gian thực tế phụ thuộc đường đi bộ thực tế.',
        distanceMeters: nearest.distanceMeters,
        estimatedMinutes: nearest.estimatedWalkMinutes,
        waypoints: [
          { lat: userLat, lng: userLng, label: 'Vị trí của bạn' },
          {
            lat: Number(((userLat + Number(nearest.latitude)) / 2).toFixed(7)),
            lng: Number(((userLng + Number(nearest.longitude)) / 2).toFixed(7)),
            label: 'Điểm giữa đường',
          },
          {
            lat: Number(nearest.latitude),
            lng: Number(nearest.longitude),
            label: nearest.branchName,
          },
        ],
        googleMapsUrl: nearest.googleMapsUrl,
      }
    : null;

  return { branches: enriched, nearest, walkingRoute };
}

export type ActionToken =
  | '[ACTION_TRANSFER]'
  | '[ACTION_PAY_BILL]'
  | '[ACTION_TOPUP]'
  | '[ACTION_HISTORY]'
  | '[ACTION_SAVINGS]'
  | '[ACTION_MORTGAGE]'
  | '[ACTION_MAP]'
  | '[ACTION_PROFILE]';

export interface ActionSuggestion {
  label: string;
  route: string;
  actionToken: ActionToken;
}

const ACTION_CATALOG: Record<ActionToken, ActionSuggestion> = {
  '[ACTION_TRANSFER]': {
    label: 'Mở Chuyển khoản',
    route: 'phl://transfer',
    actionToken: '[ACTION_TRANSFER]',
  },
  '[ACTION_PAY_BILL]': {
    label: 'Thanh toán hóa đơn',
    route: 'phl://utilities/bill',
    actionToken: '[ACTION_PAY_BILL]',
  },
  '[ACTION_TOPUP]': {
    label: 'Nạp tiền điện thoại',
    route: 'phl://utilities/topup',
    actionToken: '[ACTION_TOPUP]',
  },
  '[ACTION_HISTORY]': {
    label: 'Xem Lịch sử giao dịch',
    route: 'phl://history',
    actionToken: '[ACTION_HISTORY]',
  },
  '[ACTION_SAVINGS]': {
    label: 'Xem Tiết kiệm',
    route: 'phl://savings',
    actionToken: '[ACTION_SAVINGS]',
  },
  '[ACTION_MORTGAGE]': {
    label: 'Xem Lịch trả nợ',
    route: 'phl://mortgage',
    actionToken: '[ACTION_MORTGAGE]',
  },
  '[ACTION_MAP]': {
    label: 'Tìm chi nhánh gần nhất',
    route: 'phl://map',
    actionToken: '[ACTION_MAP]',
  },
  '[ACTION_PROFILE]': {
    label: 'Mở Hồ sơ cá nhân',
    route: 'phl://profile',
    actionToken: '[ACTION_PROFILE]',
  },
};

const ACTION_TOKEN_REGEX =
  /\[(ACTION_TRANSFER|ACTION_PAY_BILL|ACTION_TOPUP|ACTION_HISTORY|ACTION_SAVINGS|ACTION_MORTGAGE|ACTION_MAP|ACTION_PROFILE)\]/;

async function loadLiveBankingContext() {
  try {
    const [savingsRows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT termMonths, interestRate, productType FROM SavingsAccount ORDER BY termMonths ASC LIMIT 5',
    );
    const [loanRows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT interestRate, termMonths, repaymentCycle FROM MortgageLoan ORDER BY interestRate ASC LIMIT 5',
    );
    const [branchRows] = await pool.query<RowDataPacket[]>(
      'SELECT branchName, address FROM BranchLocation ORDER BY id ASC LIMIT 4',
    );
    return { savingsRows, loanRows, branchRows };
  } catch {
    return { savingsRows: [], loanRows: [], branchRows: [] };
  }
}

interface CustomerFinancialContext {
  checkingBalance: number | null;
  checkingAccountNumber: string | null;
  monthlyStats: Array<{
    ym: string;
    totalIn: number;
    totalOut: number;
    txCount: number;
  }>;
  recentTxSummaries: string[];
}

function formatVndText(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} VNĐ`;
}

async function loadCustomerFinancialContext(
  customerId?: number,
): Promise<CustomerFinancialContext> {
  if (!customerId) {
    return {
      checkingBalance: null,
      checkingAccountNumber: null,
      monthlyStats: [],
      recentTxSummaries: [],
    };
  }
  try {
    const [accRows] = await pool.query<RowDataPacket[]>(
      `SELECT accountNumber, availableBalance
       FROM BankAccount
       WHERE customerId = ? AND accountType = 'CHECKING'
       ORDER BY id ASC LIMIT 1`,
      [customerId],
    );
    const [monthRows] = await pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(bf.timestamp, '%Y-%m') AS ym,
              SUM(CASE WHEN bf.type = 'CREDIT' THEN ABS(bf.changeAmount) ELSE 0 END) AS totalIn,
              SUM(CASE WHEN bf.type = 'DEBIT' THEN ABS(bf.changeAmount) ELSE 0 END) AS totalOut,
              COUNT(*) AS txCount
       FROM BalanceFluctuation bf
       JOIN BankAccount ba ON ba.id = bf.bankAccountId
       WHERE ba.customerId = ?
       GROUP BY ym
       ORDER BY ym DESC
       LIMIT 6`,
      [customerId],
    );
    const [recentRows] = await pool.query<RowDataPacket[]>(
      `SELECT bf.type, bf.changeAmount, bf.timestamp, t.content, t.toAccName
       FROM BalanceFluctuation bf
       JOIN BankAccount ba ON ba.id = bf.bankAccountId
       JOIN Transaction t ON t.id = bf.transactionId
       WHERE ba.customerId = ?
       ORDER BY bf.timestamp DESC, bf.id DESC
       LIMIT 5`,
      [customerId],
    );

    return {
      checkingBalance: accRows[0] ? Number(accRows[0].availableBalance) : null,
      checkingAccountNumber: accRows[0] ? String(accRows[0].accountNumber) : null,
      monthlyStats: monthRows.map((r) => ({
        ym: String(r.ym),
        totalIn: Number(r.totalIn || 0),
        totalOut: Number(r.totalOut || 0),
        txCount: Number(r.txCount || 0),
      })),
      recentTxSummaries: recentRows.map((r) => {
        const sign = r.type === 'CREDIT' ? '+' : '-';
        const amt = formatVndText(Math.abs(Number(r.changeAmount || 0)));
        const desc = r.content || r.toAccName || 'Giao dịch';
        return `${sign}${amt} (${desc})`;
      }),
    };
  } catch {
    return {
      checkingBalance: null,
      checkingAccountNumber: null,
      monthlyStats: [],
      recentTxSummaries: [],
    };
  }
}

async function buildSmartLocalReply(
  message: string,
  customerCtx: CustomerFinancialContext,
): Promise<{
  reply: string;
  suggestedAction: ActionSuggestion | null;
}> {
  const lower = message.toLowerCase();
  const { savingsRows, loanRows, branchRows } = await loadLiveBankingContext();

  const savingsSummary =
    savingsRows.length > 0
      ? savingsRows
          .map((r) => `kỳ hạn ${r.termMonths} tháng: ${Number(r.interestRate).toFixed(2)}%/năm`)
          .join(', ')
      : 'kỳ hạn 6 tháng: 5.50%/năm, kỳ hạn 12 tháng: 5.80%/năm';

  const loanSummary =
    loanRows.length > 0
      ? loanRows
          .map((r) => `${Number(r.interestRate).toFixed(2)}%/năm (${r.termMonths} tháng)`)
          .join(', ')
      : '7.90%/năm (60 tháng) đến 8.20%/năm (120 tháng)';

  if (
    lower.includes('chi tiêu') ||
    lower.includes('chi tieu') ||
    lower.includes('tổng hợp') ||
    lower.includes('tong hop') ||
    lower.includes('thu chi') ||
    lower.includes('thống kê') ||
    lower.includes('thong ke') ||
    lower.includes('tiền ra') ||
    lower.includes('tiền vào') ||
    lower.includes('số dư') ||
    lower.includes('so du')
  ) {
    const monthMatch = lower.match(/tháng\s*(\d{1,2})|thang\s*(\d{1,2})/);
    const now = new Date();
    const targetMonth = monthMatch
      ? Number(monthMatch[1] || monthMatch[2])
      : now.getMonth() + 1;
    const targetYear = now.getFullYear();
    const targetYm = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
    const stat = customerCtx.monthlyStats.find((s) => s.ym === targetYm);

    const balancePart =
      customerCtx.checkingBalance !== null
        ? `Số dư khả dụng TK ${customerCtx.checkingAccountNumber}: ${formatVndText(customerCtx.checkingBalance)}. `
        : '';

    if (stat) {
      return {
        suggestedAction: ACTION_CATALOG['[ACTION_HISTORY]'],
        reply: `${balancePart}Trong tháng ${targetMonth}/${targetYear}, bạn có ${stat.txCount} giao dịch: tổng chi (tiền ra) ${formatVndText(stat.totalOut)}, tổng thu (tiền vào) ${formatVndText(stat.totalIn)}.`,
      };
    }

    const latest = customerCtx.monthlyStats[0];
    const latestNote = latest
      ? ` Kỳ gần nhất có giao dịch là ${latest.ym} (chi ${formatVndText(latest.totalOut)}, thu ${formatVndText(latest.totalIn)}, ${latest.txCount} giao dịch).`
      : '';

    return {
      suggestedAction: ACTION_CATALOG['[ACTION_HISTORY]'],
      reply: `${balancePart}Trong tháng ${targetMonth}/${targetYear} hiện chưa phát sinh giao dịch nào (chi tiêu 0 VNĐ).${latestNote}`,
    };
  }

  if (
    lower.includes('lãi suất') ||
    lower.includes('lãi xuất') ||
    lower.includes('lai suat') ||
    lower.includes('tiết kiệm') ||
    lower.includes('tiet kiem') ||
    lower.includes('gửi lãi')
  ) {
    if (lower.includes('vay') || lower.includes('thế chấp')) {
      return {
        suggestedAction: ACTION_CATALOG['[ACTION_MORTGAGE]'],
        reply: `Lãi suất vay thế chấp hiện hành tại PHL Bank đang áp dụng từ ${loanSummary}, tính theo dư nợ giảm dần và trả định kỳ hàng tháng. Bạn có thể xem chi tiết từng kỳ gốc/lãi và thanh toán trực tiếp trong mục Khoản vay thế chấp.`,
      };
    }
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_SAVINGS]'],
      reply: `Lãi suất tiết kiệm trực tuyến PHL Bank hiện tại đang áp dụng: ${savingsSummary}. Lãi suất vay thế chấp tham khảo là ${loanSummary}. Bạn có thể mở mục Tài khoản tiết kiệm để theo dõi số dư, kỳ hạn và tiền lãi dự kiến theo từng sổ.`,
    };
  }

  if (
    lower.includes('vay') ||
    lower.includes('thế chấp') ||
    lower.includes('trả nợ') ||
    lower.includes('kỳ trả')
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_MORTGAGE]'],
      reply: `Khoản vay thế chấp tại PHL Bank áp dụng lãi suất ${loanSummary}, tính lãi trên dư nợ gốc giảm dần. Sau khi bạn thanh toán xong một kỳ (xác thực OTP qua email), hệ thống sẽ tự động cập nhật dư nợ và tạo kỳ trả nợ tiếp theo trong Lịch trả nợ.`,
    };
  }

  if (
    lower.includes('lịch sử') ||
    lower.includes('giao dịch') ||
    lower.includes('tháng này') ||
    lower.includes('sao kê') ||
    lower.includes('biến động') ||
    lower.includes('số dư')
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_HISTORY]'],
      reply:
        'Bạn có thể kiểm tra số dư khả dụng, biến động số dư theo thời gian thực và sao kê chi tiết từng giao dịch (kèm mã tra cứu) ngay tại mục Lịch sử giao dịch.',
    };
  }

  if (
    lower.includes('chuyển') ||
    lower.includes('gửi tiền') ||
    lower.includes('napas') ||
    lower.includes('hạn mức') ||
    lower.includes('phí')
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_TRANSFER]'],
      reply:
        'PHL Bank hỗ trợ chuyển khoản nội bộ tức thì và chuyển nhanh liên ngân hàng Napas 24/7 (miễn phí giao dịch từ 500.000 VNĐ). Lưu ý: giao dịch trên 10.000.000 VNĐ bắt buộc xác minh khuôn mặt eKYC trước khi nhập mã OTP gửi về email (hiệu lực 2 phút).',
    };
  }

  if (
    lower.includes('nạp') &&
    (lower.includes('điện thoại') || lower.includes('thẻ') || lower.includes('di động'))
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_TOPUP]'],
      reply:
        'Bạn có thể nạp tiền điện thoại trực tiếp cho các nhà mạng (Viettel, Mobifone, Vinaphone...) với nhiều mệnh giá và xác thực OTP qua email tại mục Nạp tiền điện thoại.',
    };
  }

  if (
    lower.includes('hóa đơn') ||
    lower.includes('điện') ||
    lower.includes('nước') ||
    lower.includes('vé') ||
    lower.includes('phim') ||
    lower.includes('khách sạn') ||
    lower.includes('vnpay') ||
    lower.includes('momo')
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_PAY_BILL]'],
      reply:
        'PHL Bank hỗ trợ thanh toán hóa đơn điện/nước, đặt vé máy bay, đặt phòng khách sạn, vé xem phim và thanh toán qua cổng VNPAY/MoMo ngay trong mục Tiện ích.',
    };
  }

  if (
    lower.includes('chi nhánh') ||
    lower.includes('đường') ||
    lower.includes('bản đồ') ||
    lower.includes('địa chỉ') ||
    lower.includes('giờ làm')
  ) {
    const branchText =
      branchRows.length > 0
        ? ` Một số điểm giao dịch gần đây: ${branchRows.map((b) => `${b.branchName} (${b.address})`).join('; ')}.`
        : '';
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_MAP]'],
      reply: `Các chi nhánh/PGD PHL Bank làm việc từ 08:00 - 17:00 (Thứ 2 - Thứ 6) và 08:00 - 12:00 (Thứ 7).${branchText} Bạn có thể mở Bản đồ để tìm chi nhánh gần nhất và xem chỉ dẫn đường đi.`,
    };
  }

  if (
    lower.includes('hồ sơ') ||
    lower.includes('cá nhân') ||
    lower.includes('đổi mật khẩu') ||
    lower.includes('quên mật khẩu') ||
    lower.includes('ekyc') ||
    lower.includes('sinh trắc') ||
    lower.includes('khuôn mặt') ||
    lower.includes('otp') ||
    lower.includes('cccd')
  ) {
    return {
      suggestedAction: ACTION_CATALOG['[ACTION_PROFILE]'],
      reply:
        'Tại mục Hồ sơ cá nhân, bạn có thể cập nhật email nhận OTP, đổi mật khẩu và đăng ký sinh trắc học khuôn mặt eKYC (xác nhận mật khẩu + OTP email + chụp 2 ảnh khuôn mặt). Sinh trắc học dùng để xác thực các giao dịch giá trị cao trên 10.000.000 VNĐ.',
    };
  }

  if (
    lower.includes('xin chào') ||
    lower.includes('hello') ||
    lower.includes('hi ') ||
    lower === 'hi' ||
    lower.includes('chào') ||
    lower.includes('bạn là ai') ||
    lower.includes('giúp gì')
  ) {
    return {
      suggestedAction: null,
      reply: `Xin chào! Tôi là Trợ lý AI của PHL Mobile Banking. Tôi có thể tư vấn cho bạn về lãi suất tiết kiệm (${savingsSummary}), lãi suất vay thế chấp (${loanSummary}), chuyển khoản Napas 24/7, thanh toán hóa đơn/tiện ích, đăng ký eKYC và tìm chi nhánh gần nhất. Bạn muốn hỏi thông tin nào?`,
    };
  }

  return {
    suggestedAction: null,
    reply: `Hiện tôi có thể hỗ trợ bạn chi tiết về: lãi suất tiết kiệm (${savingsSummary}), vay thế chấp (${loanSummary}), chuyển khoản & quy định eKYC trên 10 triệu, thanh toán hóa đơn/tiện ích, hoặc tìm chi nhánh PHL Bank gần nhất. Bạn hãy nêu rõ nội dung cần tra cứu nhé.`,
  };
}

export async function askAiAssistant(message: string, customerId?: number) {
  const customerCtx = await loadCustomerFinancialContext(customerId);
  const { reply: fallbackReply, suggestedAction } = await buildSmartLocalReply(
    message,
    customerCtx,
  );

  if (!env.integrations.geminiApiKey || env.integrations.geminiApiKey.startsWith('your_')) {
    return {
      reply: fallbackReply,
      suggestedAction,
      source: 'LOCAL_BANKING_ASSISTANT',
    };
  }

  const customerContextNote =
    customerCtx.checkingBalance !== null
      ? ` Dữ liệu khách hàng hiện tại: TK ${customerCtx.checkingAccountNumber} số dư ${formatVndText(customerCtx.checkingBalance)}; thống kê theo tháng: ${
          customerCtx.monthlyStats.length > 0
            ? customerCtx.monthlyStats
                .map(
                  (s) =>
                    `${s.ym}: thu ${formatVndText(s.totalIn)}, chi ${formatVndText(s.totalOut)} (${s.txCount} GD)`,
                )
                .join('; ')
            : 'chưa có giao dịch'
        }.`
      : '';

  try {
    const systemPrompt =
      'Bạn là trợ lý ngân hàng PHL Mobile Banking. Chỉ xuất ra câu trả lời cuối cùng bằng tiếng Việt tự nhiên, ngắn gọn, lịch sự, không dùng emoji và không kèm giải thích nội bộ hay tiếng Anh. Thông tin PHL Bank: tiết kiệm trực tuyến 6 tháng 5.5%/năm, 12 tháng 5.8%/năm; vay thế chấp 7.9%-8.2%/năm; miễn phí chuyển khoản nhanh Napas 24/7 từ 500.000 VNĐ; giao dịch trên 10.000.000 VNĐ cần eKYC khuôn mặt trước OTP email (hiệu lực 2 phút). Không tự thực hiện chuyển tiền hay sửa số dư. Nếu câu hỏi liên quan đến một chức năng trong app, hãy thêm đúng 1 mã token phù hợp ở cuối câu trả lời trong danh sách: [ACTION_TRANSFER], [ACTION_PAY_BILL], [ACTION_TOPUP], [ACTION_HISTORY], [ACTION_SAVINGS], [ACTION_MORTGAGE], [ACTION_MAP], [ACTION_PROFILE].' +
      customerContextNote;

    const baseUrl = env.integrations.geminiBaseUrl;
    const isGoogleNative = baseUrl.includes('generativelanguage.googleapis.com');

    let rawAiText: string | undefined;
    if (isGoogleNative) {
      const endpoint = `${baseUrl}/v1beta/models/${env.integrations.geminiModel}:generateContent?key=${env.integrations.geminiApiKey}`;
      const response = await postJsonWithTlsFallback(
        endpoint,
        { 'Content-Type': 'application/json' },
        {
          contents: [{ parts: [{ text: `${systemPrompt} Câu hỏi: ${message}` }] }],
        },
      );
      if (response.status >= 200 && response.status < 300) {
        const json = JSON.parse(response.bodyText) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        rawAiText = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      } else {
        console.error(`[AI API Error] HTTP ${response.status}:`, response.bodyText);
      }
    } else {
      const endpoint = `${baseUrl}/v1/chat/completions`;
      const response = await postJsonWithTlsFallback(
        endpoint,
        {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.integrations.geminiApiKey}`,
        },
        {
          model: env.integrations.geminiModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: message },
          ],
          temperature: 0.4,
        },
      );
      if (response.status >= 200 && response.status < 300) {
        const json = JSON.parse(response.bodyText) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        rawAiText = json.choices?.[0]?.message?.content?.trim();
      } else {
        console.error(`[Vexon AI Error] HTTP ${response.status}:`, response.bodyText);
      }
    }

    if (rawAiText) {
      const tokenMatch = rawAiText.match(ACTION_TOKEN_REGEX);
      const extractedToken = tokenMatch?.[0] as ActionToken | undefined;
      const resolvedAction = extractedToken ? ACTION_CATALOG[extractedToken] : suggestedAction;
      const cleanReply = rawAiText.replace(ACTION_TOKEN_REGEX, '').trim() || fallbackReply;

      return {
        reply: cleanReply,
        suggestedAction: resolvedAction,
        source: isGoogleNative ? 'GEMINI_API' : 'VEXON_GEMINI_API',
      };
    }
  } catch (err) {
    console.error('[AI Chatbot Exception]', err);
  }

  return {
    reply: fallbackReply,
    suggestedAction,
    source: 'LOCAL_BANKING_ASSISTANT',
  };
}
