package vn.edu.tdtu.phlbanking.ui.customer;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.view.ContextThemeWrapper;
import android.view.LayoutInflater;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.google.android.material.bottomsheet.BottomSheetBehavior;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.DialogReceiptBinding;
import vn.edu.tdtu.phlbanking.ui.common.ApiErrors;
import vn.edu.tdtu.phlbanking.ui.common.MotionHelper;
import vn.edu.tdtu.phlbanking.utils.CurrencyUtils;

public final class ReceiptDialogHelper {

    private ReceiptDialogHelper() {}

    public static void showReceipt(
        Context context,
        String traceId,
        String typeLabel,
        long amount,
        long fee,
        String counterparty,
        String content,
        String timestamp
    ) {
        if (context == null) {
            return;
        }
        Activity activity = unwrapActivity(context);
        if (activity != null && (activity.isFinishing() || activity.isDestroyed())) {
            return;
        }

        String receiptText =
            "BIÊN LAI ĐIỆN TỬ - PHL BANK\n" +
            "-----------------------------\n" +
            "Mã giao dịch: " + safe(traceId) + "\n" +
            "Loại: " + safe(typeLabel) + "\n" +
            "Số tiền: " + CurrencyUtils.formatVnd(amount) + "\n" +
            "Phí: " + CurrencyUtils.formatVnd(fee) + "\n" +
            "Đối tác/Đích: " + safe(counterparty) + "\n" +
            "Nội dung: " + safe(content) + "\n" +
            "Thời gian: " + safe(timestamp) + "\n" +
            "Trạng thái: Thành công";

        Context themedContext = new ContextThemeWrapper(context, R.style.Theme_PHLBanking);
        BottomSheetDialog dialog = new BottomSheetDialog(themedContext);
        DialogReceiptBinding binding = DialogReceiptBinding.inflate(
            LayoutInflater.from(dialog.getContext())
        );
        dialog.setContentView(binding.getRoot());

        binding.tvReceiptCode.setText("RCP-" + safe(traceId).replace("TRC-", ""));
        binding.tvReceiptType.setText(safe(typeLabel));
        binding.tvReceiptTraceId.setText(safe(traceId));
        binding.tvReceiptFee.setText(CurrencyUtils.formatVnd(fee));
        binding.tvReceiptCounterparty.setText(safe(counterparty));
        binding.tvReceiptContent.setText(safe(content));
        binding.tvReceiptTimestamp.setText(safe(timestamp));
        binding.tvReceiptEmailStatus.setText("Đang kiểm tra trạng thái email...");

        if (amount > 0L) {
            binding.tvReceiptAmount.setText(CurrencyUtils.formatVnd(0L));
            MotionHelper.animateVndCounter(binding.tvReceiptAmount, 0L, amount, 650L);
        } else {
            binding.tvReceiptAmount.setText(CurrencyUtils.formatVnd(amount));
        }

        MotionHelper.applyTactilePress(binding.btnReceiptEmail, binding.btnReceiptShare, binding.btnReceiptClose);

        if (traceId != null && !traceId.trim().isEmpty()) {
            ApiClient.customerApi(context).getReceipt(traceId.trim()).enqueue(
                new Callback<ApiResponse<CustomerModels.ReceiptItem>>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<ApiResponse<CustomerModels.ReceiptItem>> call,
                        @NonNull Response<ApiResponse<CustomerModels.ReceiptItem>> response
                    ) {
                        if (!dialog.isShowing()) return;
                        if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                            CustomerModels.ReceiptItem r = response.body().data;
                            if (r.receiptCode != null && !r.receiptCode.isEmpty()) {
                                binding.tvReceiptCode.setText(r.receiptCode);
                            }
                            if (r.title != null && !r.title.isEmpty()) {
                                binding.tvReceiptType.setText(r.title);
                            }
                            if (r.counterpartyName != null && !r.counterpartyName.isEmpty()) {
                                binding.tvReceiptCounterparty.setText(r.counterpartyName);
                            }
                            if (r.content != null && !r.content.isEmpty()) {
                                binding.tvReceiptContent.setText(r.content);
                            }
                            binding.tvReceiptEmailStatus.setText(formatEmailStatus(r.emailStatus, r.emailedTo));
                        } else {
                            binding.tvReceiptEmailStatus.setText("Lưu tại hệ thống PHL Bank");
                        }
                    }

                    @Override
                    public void onFailure(
                        @NonNull Call<ApiResponse<CustomerModels.ReceiptItem>> call,
                        @NonNull Throwable t
                    ) {
                        if (dialog.isShowing()) {
                            binding.tvReceiptEmailStatus.setText("Lưu tại hệ thống PHL Bank");
                        }
                    }
                }
            );
        } else {
            binding.tvReceiptEmailStatus.setText("Chưa có mã tham chiếu");
            binding.btnReceiptEmail.setEnabled(false);
        }

        binding.btnReceiptEmail.setOnClickListener(v -> {
            if (traceId == null || traceId.trim().isEmpty()) return;
            binding.btnReceiptEmail.setEnabled(false);
            binding.btnReceiptEmail.setText("Đang gửi email...");
            ApiClient.customerApi(context).sendReceiptEmail(traceId.trim()).enqueue(
                new Callback<ApiResponse<CustomerModels.EmailSendResult>>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<ApiResponse<CustomerModels.EmailSendResult>> call,
                        @NonNull Response<ApiResponse<CustomerModels.EmailSendResult>> response
                    ) {
                        if (!dialog.isShowing()) return;
                        binding.btnReceiptEmail.setEnabled(true);
                        binding.btnReceiptEmail.setText("Gửi biên lai về Email");
                        if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                            CustomerModels.EmailSendResult res = response.body().data;
                            binding.tvReceiptEmailStatus.setText(formatEmailStatus(res.emailStatus, res.emailedTo));
                            if ("SENT".equalsIgnoreCase(res.emailStatus)) {
                                Toast.makeText(context, "Đã gửi biên lai về " + safe(res.emailedTo), Toast.LENGTH_SHORT).show();
                            } else if ("SKIPPED".equalsIgnoreCase(res.emailStatus)) {
                                Toast.makeText(context, "Server chưa cấu hình SMTP (.env) nên chưa gửi mail thật.", Toast.LENGTH_LONG).show();
                            } else if ("NO_EMAIL".equalsIgnoreCase(res.emailStatus)) {
                                Toast.makeText(context, "Tài khoản chưa có email. Vui lòng cập nhật email ở Hồ sơ.", Toast.LENGTH_LONG).show();
                            } else {
                                Toast.makeText(context, "Gửi email thất bại: " + safe(res.error), Toast.LENGTH_SHORT).show();
                            }
                        } else {
                            Toast.makeText(context, ApiErrors.message(response, "Không gửi được email biên lai"), Toast.LENGTH_SHORT).show();
                        }
                    }

                    @Override
                    public void onFailure(
                        @NonNull Call<ApiResponse<CustomerModels.EmailSendResult>> call,
                        @NonNull Throwable t
                    ) {
                        if (!dialog.isShowing()) return;
                        binding.btnReceiptEmail.setEnabled(true);
                        binding.btnReceiptEmail.setText("Gửi biên lai về Email");
                        Toast.makeText(context, "Mất kết nối khi gửi email", Toast.LENGTH_SHORT).show();
                    }
                }
            );
        });

        binding.btnReceiptShare.setOnClickListener(v -> {
            Intent share = new Intent(Intent.ACTION_SEND);
            share.setType("text/plain");
            share.putExtra(Intent.EXTRA_SUBJECT, "Biên lai PHL Bank - " + safe(traceId));
            share.putExtra(Intent.EXTRA_TEXT, receiptText);
            Intent chooser = Intent.createChooser(share, "Chia sẻ biên lai qua");
            if (activity == null) {
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            context.startActivity(chooser);
        });

        binding.btnReceiptClose.setOnClickListener(v -> dialog.dismiss());

        dialog.setOnShowListener(d -> {
            FrameLayout bottomSheet = dialog.findViewById(
                com.google.android.material.R.id.design_bottom_sheet
            );
            if (bottomSheet != null) {
                BottomSheetBehavior.from(bottomSheet).setState(BottomSheetBehavior.STATE_EXPANDED);
            }
            MotionHelper.staggerEntrance(
                binding.layoutReceiptHeader,
                binding.layoutReceiptHero,
                binding.cardReceiptDetails,
                binding.layoutReceiptActions
            );
        });

        dialog.show();
    }

    private static String formatEmailStatus(@Nullable String status, @Nullable String email) {
        if (status == null) return "Đã lưu biên lai";
        switch (status.toUpperCase()) {
            case "SENT":
                return "✓ Đã gửi tới " + safe(email);
            case "NO_EMAIL":
                return "Chưa có email cá nhân";
            case "SKIPPED":
                return "Đã lưu DB (chưa bật SMTP)";
            case "FAILED":
                return "Gửi email lỗi (" + safe(email) + ")";
            default:
                return "Đang xử lý (" + status + ")";
        }
    }

    @Nullable
    private static Activity unwrapActivity(@Nullable Context context) {
        while (context instanceof ContextWrapper) {
            if (context instanceof Activity) {
                return (Activity) context;
            }
            context = ((ContextWrapper) context).getBaseContext();
        }
        return null;
    }

    private static String safe(String value) {
        return value == null || value.trim().isEmpty() ? "--" : value.trim();
    }
}
