# PHL Mobile Banking — Tài Liệu Kiến Trúc, Phân Tích Thiết Kế & Đối Chiếu Rubric (10/10)

## 1. Kiến trúc hệ thống & Lý do lựa chọn công nghệ (1.0đ)

Hệ thống **PHL Mobile Banking** được thiết kế theo kiến trúc **Client–Server phân tầng (Layered Architecture)** kết hợp **Micro-service cục bộ cho xử lý sinh trắc học (eKYC Face Engine)**:

```mermaid
flowchart LR
    A["Android App (Native Java + ViewBinding)\nRetrofit2 · OkHttp · CameraX · OSMDroid · ZXing"] -->|HTTPS / REST JSON + JWT| B["API Server (Node.js + TypeScript + Express)\nZod Validation · RBAC · Rate/Attempt Guards"]
    B -->|ACID SQL Transactions| C["MySQL 8.0 (16 Tables)\nphl_mobile_banking"]
    B -->|Spawn IPC JSON| D["Python eKYC Engine\nOpenCV YuNet + SFace ONNX"]
    B -->|SMTP TLS| E["Nodemailer (Gmail SMTP)\nHTML Electronic Receipts"]
    B -->|REST API| F["Gemini AI & Google Maps\nDeep-link Action Tags & Walking"]
```

### Lý do lựa chọn công nghệ
| Thành phần | Công nghệ lựa chọn | Lý do lựa chọn (Justification) |
|---|---|---|
| **Mobile Client** | **Native Android (Java 11, ViewBinding, Material 3)** | Tối ưu hiệu năng camera (`CameraX`), bản đồ (`OSMDroid`), quét QR (`ZXing`) và kiểm soát bộ nhớ/vòng đời chặt chẽ hơn so với cross-platform. |
| **Networking** | **Retrofit 2 + OkHttp + Gson** | Khai báo REST interface rõ ràng (`CustomerApiService`, `AuthApiService`, `OfficerApiService`), hỗ trợ `AuthInterceptor` tự gắn JWT và `TokenAuthenticator` tự refresh token khi hết hạn. |
| **Backend API** | **Node.js + TypeScript + Express + Zod** | Xử lý I/O bất đồng bộ nhanh, kiểm soát kiểu tĩnh (strict TypeScript) và validate dữ liệu đầu vào chặt chẽ bằng `Zod` trước khi chạm tới tầng nghiệp vụ/CSDL. |
| **Database** | **MySQL 8.0 (`mysql2/promise`)** | Đảm bảo **ACID Transactions** (`withTransaction` + `SELECT ... FOR UPDATE`) cho mọi giao dịch tài chính, chống race-condition, double-spending và hỗ trợ `idempotencyKey` duy nhất. |
| **eKYC Biometrics** | **Python + OpenCV YuNet + SFace (ONNX)** | Chạy mô hình nhận diện khuôn mặt cục bộ không phụ thuộc dịch vụ trả phí ngoài; kiểm tra chất lượng ảnh, số lượng khuôn mặt, góc xoay chuyển động (liveness) và độ tương đồng cosine vector 128 chiều. |
| **Email & Maps & AI** | **Nodemailer SMTP · OSMDroid · Gemini API** | Gửi biên lai điện tử HTML trực tiếp về email khách hàng; hiển thị bản đồ + tuyến đường đi bộ; tích hợp chatbot có gắn thẻ điều hướng Deep-link (`[ACTION_*]`). |

---

## 2. Sơ đồ lớp — Class Diagrams (1.0đ)

### 2.1. Backend Services & Security
```mermaid
classDiagram
    class AuthService {
        +login(username, password)
        +refresh(refreshToken)
        +changePassword(userId, oldPass, newPass, otp)
        +getPinStatus(userId)
        +setupTransactionPin(userId, pass, newPin)
        +verifyTransactionPin(userId, pin)
        +updateCustomerContact(userId, updates)
    }
    class TransactionService {
        +internalTransfer(params)
        +interbankTransfer(params)
        +depositOrWithdraw(params)
        +gatewayPayment(params)
        +payMortgageInstallment(params)
        +getTransactionReceipt(customerId, traceId)
    }
    class UtilityService {
        +lookupUtilityCatalog(serviceType, billCode)
        +lookupUtilityBill(customerId, serviceType, billCode)
        +payUtilityOrder(params)
        +getCustomerUtilityBills(customerId)
    }
    class ReceiptService {
        +createReceiptInTx(conn, params)
        +dispatchReceiptEmailAsync(receiptId)
        +listCustomerReceipts(customerId, filters)
        +getReceiptByTraceId(customerId, traceId)
        +resendReceiptEmail(customerId, traceId)
    }
    class EmailService {
        +sendReceiptEmail(payload)
    }
    class EkycService {
        +getEkycStatus(userId)
        +createVerificationChallenge(userId, intent)
        +selfEnrollFace(userId, payload)
        +verifyFaceEkyc(userId, payload)
    }
    class OtpService {
        +issueOtp(userId, otpType)
        +verifyOtp(userId, otpCode, otpType)
    }
    class ServiceHubService {
        +findBranchesWithWalkingRoute(lat, lng)
        +askAiAssistant(message)
    }
    TransactionService --> ReceiptService : creates receipt
    UtilityService --> ReceiptService : creates receipt
    ReceiptService --> EmailService : sends HTML mail
    TransactionService --> OtpService : 2FA verify
    TransactionService --> EkycService : >10M verify
    UtilityService --> OtpService : 2FA verify
```

### 2.2. Android Client Architecture
```mermaid
classDiagram
    class CustomerMainActivity {
        +openAccounts(section)
        +openUtilities(mode)
        +openExplore(tab)
        +openProfile()
    }
    class TransferActivity {
        -sourceAccount: BankAccountItem
        +openConfirmBottomSheet()
        +executeTransaction()
    }
    class CustomerAccountsFragment {
        +loadData()
        +filterHistoryRows(query)
        +startMortgagePaymentFlow(loan, item)
    }
    class CustomerUtilitiesFragment {
        +openBookingForm(type, label, supplier, amount, billCode)
        +openUtilityPaySheet(...)
    }
    class CustomerExploreFragment {
        +loadBranchesAndMap()
        +sendAiMessage()
        +openActionRoute(action)
    }
    class CustomerProfileFragment {
        +loadProfile()
        +loadEkycStatus()
        +updateContact()
    }
    class PinDialogHelper {
        +requirePin(context, purpose, callback)
        +showManagePin(context)
    }
    class ReceiptDialogHelper {
        +showReceipt(context, traceId, ...)
    }
    class CustomerApiService
    CustomerMainActivity --> CustomerAccountsFragment
    CustomerMainActivity --> CustomerUtilitiesFragment
    CustomerMainActivity --> CustomerExploreFragment
    CustomerMainActivity --> CustomerProfileFragment
    TransferActivity --> PinDialogHelper
    TransferActivity --> ReceiptDialogHelper
    CustomerUtilitiesFragment --> PinDialogHelper
    CustomerUtilitiesFragment --> ReceiptDialogHelper
    CustomerAccountsFragment --> PinDialogHelper
    CustomerAccountsFragment --> ReceiptDialogHelper
    CustomerProfileFragment --> PinDialogHelper
    TransferActivity --> CustomerApiService
    CustomerAccountsFragment --> CustomerApiService
    CustomerUtilitiesFragment --> CustomerApiService
    CustomerExploreFragment --> CustomerApiService
    CustomerProfileFragment --> CustomerApiService
```

---

## 3. Thiết kế Cơ sở dữ liệu — ERD 16 bảng (1.0đ)

```mermaid
erDiagram
    UserAccount ||--o| CustomerProfile : has
    UserAccount ||--o| OfficerProfile : has
    UserAccount ||--o{ OTPVerification : requests
    UserAccount ||--o{ AuditLog : performs
    BranchLocation ||--o{ OfficerProfile : employs
    CustomerProfile ||--o{ BankAccount : owns
    BankAccount ||--o| SavingsAccount : extends
    BankAccount ||--o| MortgageLoan : extends
    MortgageLoan ||--o{ RepaymentSchedule : schedules
    BankAccount ||--o{ Transaction : from_to
    Transaction ||--o{ BalanceFluctuation : records
    Transaction ||--o| ElectronicReceipt : generates
    CustomerProfile ||--o{ ElectronicReceipt : receives
    CustomerProfile ||--o{ UtilityOrder : places
    CustomerProfile ||--o{ Notification : receives
    CustomerProfile ||--o{ PolicyNotification : receives
```

---

## 4. Bảng đối chiếu Rubric chấm điểm (10.0đ)

| Nhóm tiêu chí | Điểm | Trạng thái triển khai thực tế trong dự án |
|---|---|---|
| **1. Architecture** | 1.0 | Đã chuẩn hóa kiến trúc phân tầng Android + Node.js/TS + MySQL ACID + Python eKYC + SMTP + Gemini AI. |
| **2. Class Diagrams** | 1.0 | Đầy đủ sơ đồ lớp Backend & Android kèm quan hệ rõ ràng. |
| **2. UI Design** | 1.0 | Giao diện Midnight Navy & Champagne Gold đồng bộ, logo TDTU, MotionHelper, BottomSheet, PinDialog, ReceiptDialog. |
| **2. Database Design** | 1.0 | 16 bảng chuẩn hóa, đầy đủ PK/FK, ACID transactions, `ElectronicReceipt`, `Notification`, `AuditLog`. |
| **3. User Profiles** | 1.0 | Phân quyền Customer/Officer, Officer tạo KH + 3 TK + eKYC, tìm kiếm/cập nhật/khóa TK, Customer đổi/quên MK, sửa liên hệ có PIN. |
| **3. Security** | 1.0 | Khóa đăng nhập (5 lần sai), JWT + Revoke, **Mã PIN 6 số** (khóa 5 lần sai), **OTP 6 số** (120s, tối đa 3 lần sai), **Face eKYC** (>10 triệu), AuditLog. |
| **3. Account Management** | 0.5 | 3 loại TK (Checking, Saving, Mortgage) giao diện riêng, nạp/rút Checking & Saving, lịch sử phân trang + tìm kiếm, đổi lãi suất. |
| **3. Transaction Management** | 1.0 | Chuyển nội bộ, liên ngân hàng, VNPay/Stripe, QR Code nhận/quét, tra cứu tên người nhận, **Biên lai lưu DB + gửi Email + xem lại**. |
| **3. Utilities** | 0.5 | 7 tiện ích, **tra cứu hóa đơn Điện/Nước/ShopeePay**, giữ chỗ máy bay/phim/khách sạn, thanh toán PIN + OTP + eKYC. |
| **3. Navigation** | 0.5 | Xin quyền GPS, định vị, bản đồ `OSMDroid` 6 chi nhánh, tìm chi nhánh gần nhất, vẽ tuyến đi bộ + Google Maps walking. |
| **3. Chatbot** | 0.5 | Chatbot AI tiếng Việt (Gemini + fallback) kèm nút Deep-link điều hướng thẳng đến mọi chức năng trong app. |
| **6. Báo cáo & Demo** | 1.0 | Tài liệu đầy đủ (`README.md`, `docs/`, Postman Collection, E2E test suites). |
