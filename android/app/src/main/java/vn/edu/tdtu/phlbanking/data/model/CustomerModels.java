package vn.edu.tdtu.phlbanking.data.model;

import com.google.gson.annotations.SerializedName;
import java.util.List;

public class CustomerModels {

    public static class BankAccountItem {

        public long id;
        public String accountNumber;
        public String accountType;
        public long currentBalance;
        public long availableBalance;
        public String status;
        public Integer savingsTermMonths;
        public Double savingsInterestRate;
        public String maturityDate;
        public String productType;
        public Long accruedInterest;
        public Long loanAmount;
        public Long remainingPrincipal;
        public Double loanInterestRate;
        public String repaymentCycle;
        public String collateralInfo;
    }

    // Pagination metadata is at the same level as success and data in /accounts/history.
    public static class HistoryPage extends ApiResponse<List<HistoryItem>> {

        public int limit;
        public int offset;
        public boolean hasMore;
    }

    public static class HistoryItem {

        public long fluctuationId;
        public long changeAmount;
        public long balanceBefore;
        public long balanceAfter;
        public String direction;
        public String timestamp;
        public String accountNumber;
        public String traceId;
        public long amount;
        public long fee;
        public String content;
        public String transactionType;
        public String toBankCode;
        public String toAccName;
    }

    public static class MortgageLoanItem {

        public long id;
        public long bankAccountId;
        public String accountNumber;
        public long loanAmount;
        public long remainingPrincipal;
        public double interestRate;
        public int termMonths;
        public String repaymentCycle;
        public String collateralInfo;
        public List<RepaymentItem> schedules;
    }

    public static class RepaymentItem {

        public int periodNo;
        public String dueDate;
        public long principalAmount;
        public long interestAmount;
        public long totalAmount;
        public String status;
    }

    public static class TransactionResult {

        public boolean idempotentReplay;
        public TransactionRecord transaction;
    }

    public static class TransactionRecord {

        public long id;
        public String traceId;
        public long amount;
        public long fee;
        public String content;
        public String type;
        public String status;
        public String toBankCode;
        public String toAccName;
        public String createdAt;
    }

    public static class BranchItem {

        @SerializedName("id") public long id;
        @SerializedName("branchName") public String branchName;
        @SerializedName("address") public String address;
        // Missing coordinates must not be treated as a real point at (0, 0).
        @SerializedName("latitude") public double latitude = Double.NaN;
        @SerializedName("longitude") public double longitude = Double.NaN;
        @SerializedName("phone") public String phone;
        @SerializedName("distanceMeters") public int distanceMeters = -1;
        @SerializedName("estimatedWalkMinutes") public int estimatedWalkMinutes = -1;
        @SerializedName("googleMapsUrl") public String googleMapsUrl;
    }

    public static class BranchesResponse {

        @SerializedName("branches") public List<BranchItem> branches;
        @SerializedName("nearest") public BranchItem nearest;
        @SerializedName("walkingRoute") public WalkingRoute walkingRoute;
    }

    public static class WalkingRoute {

        @SerializedName("mode") public String mode;
        @SerializedName("algorithm") public String algorithm;
        @SerializedName("note") public String note;
        @SerializedName("distanceMeters") public int distanceMeters;
        @SerializedName("estimatedMinutes") public int estimatedMinutes;
        @SerializedName("waypoints") public List<Waypoint> waypoints;
        @SerializedName("googleMapsUrl") public String googleMapsUrl;
    }

    public static class Waypoint {

        @SerializedName("lat") public double lat = Double.NaN;
        @SerializedName("lng") public double lng = Double.NaN;
        @SerializedName("label") public String label;
    }

    public static class AiChatResponse {

        public String reply;
        public SuggestedAction suggestedAction;
        public String source;
    }

    public static class SuggestedAction {

        public String label;
        public String route;
        public String actionToken;
    }

    public static class NotificationsResponse {

        public List<HistoryItem> balanceAlerts;
        public List<PolicyAlert> policyAlerts;
        public List<NotificationItem> notifications;
    }

    public static class NotificationItem {

        public long id;
        public long customerId;
        public Long bankAccountId;
        public Long transactionId;
        public String accountNumber;
        public String accountType;
        public String ownerName;
        public String category;
        public String direction;
        public Long amount;
        public Long balanceBefore;
        public Long balanceAfter;
        public String traceId;
        public String title;
        public String message;
        public boolean isRead;
        public String createdAt;
    }

    public static class PolicyAlert {

        public String id;
        public String title;
        public String message;
        public String publishedAt;
    }

    public static class UtilityBillItem {

        public String serviceType;
        public String label;
        public String supplier;
        public String billCode;
        public long amount;
        public String status;
    }

    public static class PinStatus {

        public boolean hasPin;
        public int failedAttempts;
        public String lockedUntil;
    }

    public static class BillLookupResult {

        public String serviceType;
        public String supplier;
        public String billCode;
        public String customerName;
        public String address;
        public String period;
        public Integer oldIndex;
        public Integer newIndex;
        public String usageLabel;
        public String merchantName;
        public String orderTitle;
        public Integer itemsCount;
        public String dueDate;
        public long amount;
        public long originalAmount;
        public String status;
        public String paidAt;
    }

    public static class ReceiptItem {

        public long id;
        public String receiptCode;
        public long transactionId;
        public long customerId;
        public String traceId;
        public String category;
        public String title;
        public long amount;
        public long fee;
        public long totalAmount;
        public String fromAccountNumber;
        public String toAccountNumber;
        public String counterpartyName;
        public String content;
        public String emailedTo;
        public String emailStatus;
        public String emailedAt;
        public String createdAt;
    }

    public static class ReceiptsPage extends ApiResponse<List<ReceiptItem>> {

        public int limit;
        public int offset;
        public boolean hasMore;
    }

    public static class EmailSendResult {

        public String receiptCode;
        public String traceId;
        public String emailStatus;
        public String emailedTo;
        public String error;
    }

    public static class VirtualCardItem {

        public long id;
        public long customerId;
        public long bankAccountId;
        public String cardNumber;
        public String cardHolderName;
        public String cardNetwork;
        public int expiryMonth;
        public int expiryYear;
        public String cvc;
        public String status;
        public String accountNumber;
        public String accountType;
        public long availableBalance;
    }
}
