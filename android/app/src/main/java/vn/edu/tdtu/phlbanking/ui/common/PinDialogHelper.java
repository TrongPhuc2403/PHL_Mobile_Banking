package vn.edu.tdtu.phlbanking.ui.common;

import android.content.Context;
import android.view.ContextThemeWrapper;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.Toast;
import androidx.annotation.NonNull;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import java.util.HashMap;
import java.util.Map;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.DialogPinEntryBinding;

public final class PinDialogHelper {

    public interface PinVerifiedCallback {
        void onVerified(@NonNull String pin);
    }

    private PinDialogHelper() {}

    public static void requirePin(
        @NonNull Context context,
        @NonNull String purposeText,
        @NonNull PinVerifiedCallback callback
    ) {
        ApiClient.customerApi(context).getPinStatus().enqueue(
            new Callback<ApiResponse<CustomerModels.PinStatus>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                    @NonNull Response<ApiResponse<CustomerModels.PinStatus>> response
                ) {
                    if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                        boolean hasPin = response.body().data.hasPin;
                        if (hasPin) {
                            showVerifyDialog(context, purposeText, callback);
                        } else {
                            showSetupDialog(
                                context,
                                false,
                                "Bạn chưa có mã PIN giao dịch. Thiết lập mã PIN 6 số để tiếp tục: " + purposeText,
                                callback
                            );
                        }
                    } else {
                        Toast.makeText(
                            context,
                            ApiErrors.message(response, "Không kiểm tra được trạng thái mã PIN"),
                            Toast.LENGTH_SHORT
                        ).show();
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                    @NonNull Throwable t
                ) {
                    Toast.makeText(context, "Mất kết nối khi kiểm tra mã PIN", Toast.LENGTH_SHORT).show();
                }
            }
        );
    }

    public static void showManagePin(@NonNull Context context) {
        ApiClient.customerApi(context).getPinStatus().enqueue(
            new Callback<ApiResponse<CustomerModels.PinStatus>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                    @NonNull Response<ApiResponse<CustomerModels.PinStatus>> response
                ) {
                    if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                        boolean hasPin = response.body().data.hasPin;
                        showSetupDialog(
                            context,
                            hasPin,
                            hasPin
                                ? "Nhập mật khẩu đăng nhập và mã PIN hiện tại để đổi mã PIN mới."
                                : "Tạo mã PIN 6 chữ số để bảo vệ giao dịch và thay đổi thông tin.",
                            pin -> Toast.makeText(context, "Đã lưu mã PIN giao dịch.", Toast.LENGTH_SHORT).show()
                        );
                    } else {
                        Toast.makeText(
                            context,
                            ApiErrors.message(response, "Không tải được trạng thái mã PIN"),
                            Toast.LENGTH_SHORT
                        ).show();
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                    @NonNull Throwable t
                ) {
                    Toast.makeText(context, "Mất kết nối khi kiểm tra mã PIN", Toast.LENGTH_SHORT).show();
                }
            }
        );
    }

    private static void showVerifyDialog(
        @NonNull Context context,
        @NonNull String purposeText,
        @NonNull PinVerifiedCallback callback
    ) {
        Context themed = new ContextThemeWrapper(context, R.style.Theme_PHLBanking);
        BottomSheetDialog dialog = new BottomSheetDialog(themed);
        DialogPinEntryBinding binding = DialogPinEntryBinding.inflate(LayoutInflater.from(dialog.getContext()));
        dialog.setContentView(binding.getRoot());

        binding.tvPinDialogTitle.setText("Xác thực mã PIN");
        binding.tvPinDialogSubtitle.setText(purposeText);
        binding.btnPinSubmit.setText("Xác nhận PIN");
        binding.btnPinCancel.setOnClickListener(v -> dialog.dismiss());

        binding.btnPinSubmit.setOnClickListener(v -> {
            String pin = text(binding.edtPinCode);
            if (!pin.matches("^\\d{6}$")) {
                showError(binding, "Mã PIN phải gồm đúng 6 chữ số.");
                return;
            }
            binding.tvPinError.setVisibility(View.GONE);
            binding.btnPinSubmit.setEnabled(false);

            Map<String, String> body = new HashMap<>();
            body.put("pin", pin);
            ApiClient.customerApi(context).verifyPin(body).enqueue(
                new Callback<ApiResponse<Map<String, Object>>>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<ApiResponse<Map<String, Object>>> call,
                        @NonNull Response<ApiResponse<Map<String, Object>>> response
                    ) {
                        binding.btnPinSubmit.setEnabled(true);
                        if (response.isSuccessful() && response.body() != null && response.body().success) {
                            dialog.dismiss();
                            callback.onVerified(pin);
                        } else {
                            showError(binding, ApiErrors.message(response, "Mã PIN không chính xác."));
                        }
                    }

                    @Override
                    public void onFailure(
                        @NonNull Call<ApiResponse<Map<String, Object>>> call,
                        @NonNull Throwable t
                    ) {
                        binding.btnPinSubmit.setEnabled(true);
                        showError(binding, "Mất kết nối máy chủ khi xác thực PIN.");
                    }
                }
            );
        });

        dialog.show();
    }

    private static void showSetupDialog(
        @NonNull Context context,
        boolean hasExistingPin,
        @NonNull String subtitle,
        @NonNull PinVerifiedCallback callback
    ) {
        Context themed = new ContextThemeWrapper(context, R.style.Theme_PHLBanking);
        BottomSheetDialog dialog = new BottomSheetDialog(themed);
        DialogPinEntryBinding binding = DialogPinEntryBinding.inflate(LayoutInflater.from(dialog.getContext()));
        dialog.setContentView(binding.getRoot());

        binding.tvPinDialogTitle.setText(hasExistingPin ? "Đổi mã PIN giao dịch" : "Thiết lập mã PIN giao dịch");
        binding.tvPinDialogSubtitle.setText(subtitle);
        binding.tilPinPassword.setVisibility(View.VISIBLE);
        binding.tilCurrentPin.setVisibility(hasExistingPin ? View.VISIBLE : View.GONE);
        binding.tilPinCode.setHint("Mã PIN mới (6 chữ số)");
        binding.tilPinConfirm.setVisibility(View.VISIBLE);
        binding.btnPinSubmit.setText(hasExistingPin ? "Lưu mã PIN mới" : "Tạo mã PIN & Tiếp tục");
        binding.btnPinCancel.setOnClickListener(v -> dialog.dismiss());

        binding.btnPinSubmit.setOnClickListener(v -> {
            String password = text(binding.edtPinPassword);
            String currentPin = text(binding.edtCurrentPin);
            String newPin = text(binding.edtPinCode);
            String confirmPin = text(binding.edtPinConfirm);

            if (password.length() < 4) {
                showError(binding, "Vui lòng nhập mật khẩu đăng nhập hiện tại.");
                return;
            }
            if (hasExistingPin && !currentPin.matches("^\\d{6}$")) {
                showError(binding, "Mã PIN hiện tại phải gồm 6 chữ số.");
                return;
            }
            if (!newPin.matches("^\\d{6}$")) {
                showError(binding, "Mã PIN mới phải gồm đúng 6 chữ số.");
                return;
            }
            if (!newPin.equals(confirmPin)) {
                showError(binding, "Mã PIN nhập lại không khớp.");
                return;
            }

            binding.tvPinError.setVisibility(View.GONE);
            binding.btnPinSubmit.setEnabled(false);

            Map<String, String> body = new HashMap<>();
            body.put("currentPassword", password);
            body.put("newPin", newPin);
            if (hasExistingPin) {
                body.put("currentPin", currentPin);
            }

            ApiClient.customerApi(context).setupPin(body).enqueue(
                new Callback<ApiResponse<CustomerModels.PinStatus>>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                        @NonNull Response<ApiResponse<CustomerModels.PinStatus>> response
                    ) {
                        binding.btnPinSubmit.setEnabled(true);
                        if (response.isSuccessful() && response.body() != null && response.body().success) {
                            dialog.dismiss();
                            Toast.makeText(context, "Thiết lập mã PIN thành công.", Toast.LENGTH_SHORT).show();
                            callback.onVerified(newPin);
                        } else {
                            showError(binding, ApiErrors.message(response, "Không thể thiết lập mã PIN."));
                        }
                    }

                    @Override
                    public void onFailure(
                        @NonNull Call<ApiResponse<CustomerModels.PinStatus>> call,
                        @NonNull Throwable t
                    ) {
                        binding.btnPinSubmit.setEnabled(true);
                        showError(binding, "Mất kết nối máy chủ khi lưu mã PIN.");
                    }
                }
            );
        });

        dialog.show();
    }

    private static void showError(@NonNull DialogPinEntryBinding binding, @NonNull String message) {
        binding.tvPinError.setText(message);
        binding.tvPinError.setVisibility(View.VISIBLE);
    }

    private static String text(com.google.android.material.textfield.TextInputEditText editText) {
        return editText.getText() == null ? "" : editText.getText().toString().trim();
    }
}
