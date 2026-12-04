package vn.edu.tdtu.phlbanking.ui.customer;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.DialogVirtualCardDetailBinding;
import vn.edu.tdtu.phlbanking.ui.common.ApiErrors;
import vn.edu.tdtu.phlbanking.ui.common.PinDialogHelper;
import vn.edu.tdtu.phlbanking.utils.CurrencyUtils;

/**
 * Hiển thị chi tiết Thẻ phi vật lý PHL sau khi xác thực mã PIN thành công.
 */
public final class VirtualCardDetailHelper {

    private VirtualCardDetailHelper() {}

    public static void openWithPin(
        @NonNull Context context,
        @NonNull CustomerModels.VirtualCardItem card,
        @Nullable Runnable onStatusChanged,
        @Nullable Runnable onPayUtilities
    ) {
        String digits = card.cardNumber != null ? card.cardNumber.replaceAll("\\D", "") : "";
        String last4 = digits.length() >= 4 ? digits.substring(digits.length() - 4) : "****";
        PinDialogHelper.requirePin(
            context,
            "Nhập mã PIN để xem thông tin thẻ •••• " + last4,
            pin -> showDetailSheet(context, card, onStatusChanged, onPayUtilities)
        );
    }

    private static void showDetailSheet(
        @NonNull Context context,
        @NonNull CustomerModels.VirtualCardItem card,
        @Nullable Runnable onStatusChanged,
        @Nullable Runnable onPayUtilities
    ) {
        BottomSheetDialog sheet = new BottomSheetDialog(context);
        DialogVirtualCardDetailBinding db = DialogVirtualCardDetailBinding.inflate(
            LayoutInflater.from(context)
        );
        sheet.setContentView(db.getRoot());

        boolean isActive = "ACTIVE".equalsIgnoreCase(card.status);
        String network = "MASTERCARD".equalsIgnoreCase(card.cardNetwork) ? "MASTERCARD" : "VISA";

        db.tvDetailCardNetwork.setText(network);
        db.tvDetailCardBadge.setText(isActive ? "HOẠT ĐỘNG" : "ĐÃ KHÓA");
        db.tvDetailCardBadge.setBackgroundResource(
            isActive ? R.drawable.bg_pill_emerald : R.drawable.bg_pill_danger
        );
        db.tvDetailCardBadge.setTextColor(
            ContextCompat.getColor(
                context,
                isActive ? R.color.phl_emerald_dark : R.color.phl_danger
            )
        );

        db.tvDetailCardNumber.setText(formatFullCardNumber(card.cardNumber));
        db.tvDetailCardHolder.setText(
            card.cardHolderName != null ? card.cardHolderName.toUpperCase(Locale.ROOT) : "PHL MEMBER"
        );
        db.tvDetailCardExpiry.setText(
            String.format(Locale.US, "%02d/%02d", card.expiryMonth, card.expiryYear % 100)
        );
        db.tvDetailCardCvc.setText(card.cvc != null ? card.cvc : "---");

        String accTypeLabel = "SAVINGS".equalsIgnoreCase(card.accountType)
            ? "TK Tiết kiệm"
            : "TK Thanh toán";
        db.tvDetailLinkedAccount.setText(
            "Tài khoản nguồn: " + accTypeLabel + " · " + card.accountNumber
        );
        db.tvDetailAvailableBalance.setText(
            "Số dư khả dụng: " + CurrencyUtils.formatVnd(card.availableBalance)
        );

        db.btnCopyCardNumber.setOnClickListener(v ->
            copyToClipboard(context, "PHL Card Number", card.cardNumber, "Đã sao chép số thẻ")
        );
        db.btnCopyCardCvc.setOnClickListener(v ->
            copyToClipboard(context, "PHL Card CVC", card.cvc, "Đã sao chép mã CVC")
        );

        db.btnDetailLockCard.setText(isActive ? "Khóa thẻ" : "Mở khóa thẻ");
        db.btnDetailLockCard.setIconResource(isActive ? R.drawable.ic_lock : R.drawable.ic_unlock);
        db.btnDetailLockCard.setOnClickListener(v -> {
            String nextStatus = isActive ? "LOCKED" : "ACTIVE";
            String actionLabel = isActive ? "khóa thẻ" : "mở khóa thẻ";
            PinDialogHelper.requirePin(
                context,
                "Xác nhận " + actionLabel,
                pin -> {
                    db.btnDetailLockCard.setEnabled(false);
                    Map<String, String> body = new HashMap<>();
                    body.put("status", nextStatus);
                    ApiClient.customerApi(context).updateVirtualCardStatus(card.id, body).enqueue(
                        new Callback<ApiResponse<CustomerModels.VirtualCardItem>>() {
                            @Override
                            public void onResponse(
                                @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                                @NonNull Response<ApiResponse<CustomerModels.VirtualCardItem>> response
                            ) {
                                db.btnDetailLockCard.setEnabled(true);
                                if (response.isSuccessful()) {
                                    Toast.makeText(
                                        context,
                                        isActive ? "Đã khóa thẻ phi vật lý" : "Đã mở khóa thẻ phi vật lý",
                                        Toast.LENGTH_SHORT
                                    ).show();
                                    sheet.dismiss();
                                    if (onStatusChanged != null) onStatusChanged.run();
                                } else {
                                    Toast.makeText(
                                        context,
                                        ApiErrors.message(response, "Không cập nhật được trạng thái thẻ"),
                                        Toast.LENGTH_LONG
                                    ).show();
                                }
                            }

                            @Override
                            public void onFailure(
                                @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                                @NonNull Throwable t
                            ) {
                                db.btnDetailLockCard.setEnabled(true);
                                Toast.makeText(context, "Lỗi kết nối máy chủ", Toast.LENGTH_SHORT).show();
                            }
                        }
                    );
                }
            );
        });

        if (onPayUtilities != null) {
            db.btnDetailPayUtilities.setVisibility(View.VISIBLE);
            db.btnDetailPayUtilities.setOnClickListener(v -> {
                if (!isActive) {
                    Toast.makeText(
                        context,
                        "Thẻ đang bị khóa. Vui lòng mở khóa trước khi thanh toán.",
                        Toast.LENGTH_SHORT
                    ).show();
                    return;
                }
                sheet.dismiss();
                onPayUtilities.run();
            });
        } else {
            db.btnDetailPayUtilities.setVisibility(View.GONE);
        }

        sheet.show();
    }

    public static String formatFullCardNumber(@Nullable String raw) {
        if (raw == null || raw.isEmpty()) return "•••• •••• •••• ••••";
        String digits = raw.replaceAll("\\D", "");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < digits.length(); i++) {
            if (i > 0 && i % 4 == 0) sb.append(' ');
            sb.append(digits.charAt(i));
        }
        return sb.toString();
    }

    public static String formatMaskedCardNumber(@Nullable String raw) {
        if (raw == null || raw.length() < 4) return "•••• •••• •••• ••••";
        String digits = raw.replaceAll("\\D", "");
        String last4 = digits.length() >= 4 ? digits.substring(digits.length() - 4) : digits;
        String first4 = digits.length() >= 4 ? digits.substring(0, 4) : "4539";
        return first4 + " •••• •••• " + last4;
    }

    private static void copyToClipboard(
        @NonNull Context context,
        @NonNull String label,
        @Nullable String value,
        @NonNull String toastMsg
    ) {
        if (value == null || value.isEmpty()) return;
        ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            cm.setPrimaryClip(ClipData.newPlainText(label, value));
            Toast.makeText(context, toastMsg, Toast.LENGTH_SHORT).show();
        }
    }
}
