package vn.edu.tdtu.phlbanking.ui.customer;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.transition.AutoTransition;
import android.transition.TransitionManager;
import android.view.ContextThemeWrapper;
import android.view.KeyEvent;
import android.view.LayoutInflater;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import com.google.android.material.bottomsheet.BottomSheetBehavior;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import com.google.gson.Gson;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.ActivityTransferBinding;
import vn.edu.tdtu.phlbanking.databinding.BottomSheetTransferConfirmBinding;
import vn.edu.tdtu.phlbanking.ui.common.ApiErrors;
import vn.edu.tdtu.phlbanking.ui.common.BankNotificationHelper;
import vn.edu.tdtu.phlbanking.ui.common.MotionHelper;
import vn.edu.tdtu.phlbanking.utils.CurrencyUtils;

public class TransferActivity extends AppCompatActivity {

    public static final String EXTRA_MODE = "extra_mode";
    public static final String EXTRA_SOURCE_ACC = "extra_source_acc";
    public static final String EXTRA_AVAILABLE_BAL = "extra_available_bal";
    public static final String EXTRA_DEST_ACC = "extra_dest_acc";
    public static final String EXTRA_CONTENT = "extra_content";

    private static final long EKYC_THRESHOLD_VND = 10_000_000L;

    private ActivityTransferBinding binding;
    private String sourceAccount = "";
    private String sourceAccountType = "CHECKING";
    private long sourceAvailableBalance = 0L;
    private final List<CustomerModels.BankAccountItem> transactableAccounts = new ArrayList<>();
    private String currentMode = "INTERNAL";
    private String verifiedEkycToken = null;
    private BottomSheetTransferConfirmBinding activeSheetBinding = null;
    private Map<String, Object> activeIntent;
    private long verifiedUntil;
    private boolean otpRequested;
    private Call<ApiResponse<Map<String, Object>>> lookupAccountCall;
    private String lookedUpAccountNumber = null;
    private String lookedUpOwnerName = null;
    private final Handler lookupHandler = new Handler(Looper.getMainLooper());
    private final Runnable pendingLookupRunnable = () -> {
        if (!isFinishing() && !isDestroyed() && binding != null && "INTERNAL".equals(currentMode)) {
            String current = binding.edtDestAccount.getText() == null
                ? ""
                : binding.edtDestAccount.getText().toString().trim();
            if (!current.isEmpty() && !current.equals(lookedUpAccountNumber)) {
                lookupDestAccountOwner();
            }
        }
    };

    private final ActivityResultLauncher<Intent> qrScanLauncher = registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(),
        result -> {
            if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                Intent data = result.getData();
                String accNo = data.getStringExtra(QrScanActivity.EXTRA_ACCOUNT_NUMBER);
                String bankCode = data.getStringExtra(QrScanActivity.EXTRA_BANK_CODE);
                String ownerName = data.getStringExtra(QrScanActivity.EXTRA_OWNER_NAME);
                long qrAmount = data.getLongExtra(QrScanActivity.EXTRA_AMOUNT, 0L);
                String qrContent = data.getStringExtra(QrScanActivity.EXTRA_CONTENT);

                if (bankCode != null && !bankCode.isEmpty() && !"PHL".equalsIgnoreCase(bankCode)) {
                    binding.chipInterbank.setChecked(true);
                    applyMode("INTERBANK", true);
                    binding.edtBankCode.setText(bankCode.toUpperCase());
                } else {
                    binding.chipInternal.setChecked(true);
                    applyMode("INTERNAL", true);
                }
                if (accNo != null && !accNo.isEmpty()) {
                    binding.edtDestAccount.setText(accNo);
                    if (accNo.equals(sourceAccount)) {
                        Toast.makeText(
                            this,
                            "Mã QR trùng với tài khoản nguồn đang chọn. Vui lòng đổi tài khoản nguồn hoặc quét QR tài khoản khác.",
                            Toast.LENGTH_LONG
                        ).show();
                    }
                }
                if (ownerName != null && !ownerName.isEmpty()) {
                    binding.edtDestName.setText(ownerName);
                    if ("INTERNAL".equals(currentMode)) {
                        binding.tvDestAccountOwner.setText("Chủ tài khoản (QR): " + ownerName.toUpperCase());
                        binding.tvDestAccountOwner.setTextColor(
                            ContextCompat.getColor(this, R.color.phl_emerald_dark)
                        );
                        binding.tvDestAccountOwner.setVisibility(View.VISIBLE);
                    }
                }
                if (qrAmount > 0L) {
                    binding.edtAmount.setText(String.valueOf(qrAmount));
                }
                if (qrContent != null && !qrContent.isEmpty()) {
                    binding.edtContent.setText(qrContent);
                }
                if ("INTERNAL".equals(currentMode) && accNo != null && accNo.length() >= 6) {
                    lookupDestAccountOwner();
                }
                Toast.makeText(
                    this,
                    "Đã quét QR tài khoản: " + (accNo == null ? "" : accNo) +
                        (ownerName != null && !ownerName.isEmpty() ? " (" + ownerName + ")" : ""),
                    Toast.LENGTH_LONG
                ).show();
            }
        }
    );

    private final ActivityResultLauncher<Intent> ekycLauncher = registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(),
        result -> {
            if (
                result.getResultCode() == RESULT_OK &&
                result.getData() != null &&
                activeIntent != null &&
                String.valueOf(activeIntent.get("idempotencyKey")).equals(
                    result.getData().getStringExtra("idempotencyKey")
                )
            ) {
                verifiedEkycToken = result
                    .getData()
                    .getStringExtra(FaceEkycActivity.RESULT_EKYC_TOKEN);
                if (verifiedEkycToken != null && activeSheetBinding != null) {
                    activeSheetBinding.btnVerifyEkyc.setText("Đã xác minh khuôn mặt eKYC");
                    verifiedUntil = android.os.SystemClock.elapsedRealtime() + 300_000;
                    activeSheetBinding.btnSendOtp.setEnabled(true);
                    activeSheetBinding.edtConfirmOtp.setEnabled(true);
                    activeSheetBinding.tvSecurityProgress.setText(
                        "✓ Khuôn mặt khớp ảnh gốc · Bước 2: nhấn Gửi OTP rồi nhập mã nhận được."
                    );
                    activeSheetBinding.boxEkycStep.setBackgroundResource(
                        R.drawable.bg_pill_emerald
                    );
                    activeSheetBinding.imgEkycStepIcon.setImageResource(
                        R.drawable.ic_check_verified
                    );
                    activeSheetBinding.imgEkycStepIcon.setColorFilter(
                        ContextCompat.getColor(this, R.color.phl_emerald)
                    );
                    activeSheetBinding.tvEkycStepNote.setText(
                        "Đã hoàn tất xác minh sinh trắc học eKYC"
                    );
                    activeSheetBinding.tvEkycStepNote.setTextColor(
                        ContextCompat.getColor(this, R.color.phl_emerald_dark)
                    );
                }
            }
        }
    );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityTransferBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        binding.toolbarTransfer.setNavigationIcon(R.drawable.ic_arrow_back);
        binding.toolbarTransfer.setNavigationOnClickListener(v -> finish());

        sourceAccount = getIntent().getStringExtra(EXTRA_SOURCE_ACC);
        sourceAvailableBalance = getIntent().getLongExtra(EXTRA_AVAILABLE_BAL, 0);
        if (sourceAccount == null || sourceAccount.isEmpty()) {
            sourceAccount = "";
            binding.btnContinueTransfer.setEnabled(false);
        } else {
            updateSourceAccountDisplay();
        }
        loadSourceAccount();
        binding.cardSourceAccount.setOnClickListener(v -> showSourceAccountPicker());

        String initialDestAcc = getIntent().getStringExtra(EXTRA_DEST_ACC);
        if (initialDestAcc != null && !initialDestAcc.trim().isEmpty()) {
            binding.edtDestAccount.setText(initialDestAcc.trim());
        }
        String initialContent = getIntent().getStringExtra(EXTRA_CONTENT);
        if (initialContent != null && !initialContent.trim().isEmpty()) {
            binding.edtContent.setText(initialContent.trim());
        }

        binding.tilDestAccount.setEndIconMode(com.google.android.material.textfield.TextInputLayout.END_ICON_CUSTOM);
        binding.tilDestAccount.setEndIconDrawable(R.drawable.ic_m2_chevron_down);
        binding.tilDestAccount.setEndIconContentDescription("Chọn tài khoản của tôi");
        binding.tilDestAccount.setEndIconOnClickListener(v -> showDestAccountPicker());

        String initialMode = getIntent().getStringExtra(EXTRA_MODE);
        if ("DEPOSIT".equalsIgnoreCase(initialMode)) {
            binding.chipDeposit.setChecked(true);
            applyMode("DEPOSIT", false);
        } else if ("WITHDRAW".equalsIgnoreCase(initialMode)) {
            binding.chipWithdraw.setChecked(true);
            applyMode("WITHDRAW", false);
        } else if ("GATEWAY".equalsIgnoreCase(initialMode)) {
            binding.chipGateway.setChecked(true);
            applyMode("GATEWAY", false);
        } else {
            applyMode("INTERNAL", false);
        }

        binding.chipTransferMode.setOnCheckedStateChangeListener((group, checkedIds) -> {
            if (checkedIds.isEmpty()) return;
            int id = checkedIds.get(0);
            if (id == R.id.chipInternal) applyMode("INTERNAL", true);
            else if (id == R.id.chipInterbank) applyMode("INTERBANK", true);
            else if (id == R.id.chipGateway) applyMode("GATEWAY", true);
            else if (id == R.id.chipDeposit) applyMode("DEPOSIT", true);
            else if (id == R.id.chipWithdraw) applyMode("WITHDRAW", true);
        });

        binding.chipGroupGatewayProvider.setOnCheckedStateChangeListener((group, checkedIds) -> {
            if (checkedIds.isEmpty() || !"GATEWAY".equals(currentMode)) return;
            boolean isStripe = checkedIds.get(0) == R.id.chipProviderStripe;
            binding.edtBankCode.setText(isStripe ? "STRIPE" : "VNPAY");
            binding.edtDestName.setText(isStripe ? "PHL Global Store (Stripe)" : "Đối tác VNPay QR");
            binding.edtContent.setText(
                isStripe ? "Thanh toan quoc te qua Stripe" : "Thanh toan don hang qua VNPay QR"
            );
        });

        binding.chipGroupChannelOption.setOnCheckedStateChangeListener((group, checkedIds) -> {
            if (checkedIds.isEmpty()) return;
            boolean primary = checkedIds.get(0) == R.id.chipChannelPrimary;
            if ("DEPOSIT".equals(currentMode)) {
                binding.edtContent.setText(
                    primary ? "Nap tien mat tai quay PHL" : "Nap tien tu ngan hang lien ket"
                );
            } else if ("WITHDRAW".equals(currentMode)) {
                binding.edtContent.setText(
                    primary ? "Rut tien mat tai quay PHL" : "Rut tien mat tai ATM PHL"
                );
            }
        });

        setupQuickAmountPresets();
        setupAmountWatcher();
        setupDestAccountLookup();

        MotionHelper.staggerEntrance(binding.cardSourceAccount, binding.cardTransferForm);
        MotionHelper.applyTactilePress(
            binding.btnContinueTransfer,
            binding.chipPreset100k,
            binding.chipPreset500k,
            binding.chipPreset1m,
            binding.chipPreset5m,
            binding.chipPreset15m
        );

        binding.btnContinueTransfer.setOnClickListener(v -> openConfirmBottomSheet());
        binding.btnScanQrTransfer.setOnClickListener(v -> {
            qrScanLauncher.launch(new Intent(this, QrScanActivity.class));
            MotionHelper.applyActivityTransition(this);
        });
    }

    @Override
    public void finish() {
        super.finish();
        MotionHelper.applyActivityTransition(this);
    }

    @Override
    protected void onDestroy() {
        lookupHandler.removeCallbacksAndMessages(null);
        if (lookupAccountCall != null && !lookupAccountCall.isCanceled()) {
            lookupAccountCall.cancel();
        }
        lookupAccountCall = null;
        super.onDestroy();
    }

    private void setupDestAccountLookup() {
        binding.edtDestAccount.addTextChangedListener(
            new TextWatcher() {
                @Override
                public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

                @Override
                public void onTextChanged(CharSequence s, int start, int before, int count) {
                    binding.tilDestAccount.setError(null);
                    clearDestAccountLookup();
                }

                @Override
                public void afterTextChanged(Editable s) {
                    if ("INTERNAL".equals(currentMode) && s != null && s.toString().trim().length() >= 6) {
                        lookupHandler.postDelayed(pendingLookupRunnable, 600L);
                    }
                }
            }
        );

        binding.edtDestAccount.setOnFocusChangeListener((v, hasFocus) -> {
            if (!hasFocus && "INTERNAL".equals(currentMode)) {
                lookupHandler.removeCallbacks(pendingLookupRunnable);
                String current = binding.edtDestAccount.getText() == null
                    ? ""
                    : binding.edtDestAccount.getText().toString().trim();
                if (!current.isEmpty() && !current.equals(lookedUpAccountNumber) && (lookupAccountCall == null || lookupAccountCall.isCanceled())) {
                    lookupDestAccountOwner();
                }
            }
        });

        binding.edtDestAccount.setOnEditorActionListener((v, actionId, event) -> {
            boolean isSubmitAction =
                actionId == EditorInfo.IME_ACTION_SEARCH ||
                actionId == EditorInfo.IME_ACTION_DONE ||
                actionId == EditorInfo.IME_ACTION_NEXT ||
                actionId == EditorInfo.IME_NULL ||
                (event != null &&
                    event.getKeyCode() == KeyEvent.KEYCODE_ENTER &&
                    event.getAction() == KeyEvent.ACTION_DOWN);
            if (isSubmitAction && "INTERNAL".equals(currentMode)) {
                lookupDestAccountOwner();
                return actionId != EditorInfo.IME_ACTION_NEXT;
            }
            return false;
        });

        binding.edtDestAccount.setOnKeyListener((v, keyCode, event) -> {
            if (
                keyCode == KeyEvent.KEYCODE_ENTER &&
                event.getAction() == KeyEvent.ACTION_UP &&
                "INTERNAL".equals(currentMode)
            ) {
                if (lookupAccountCall == null || lookupAccountCall.isCanceled()) {
                    String current = binding.edtDestAccount.getText() == null
                        ? ""
                        : binding.edtDestAccount.getText().toString().trim();
                    if (!current.equals(lookedUpAccountNumber)) {
                        lookupDestAccountOwner();
                    }
                }
                return true;
            }
            return false;
        });
    }

    private void clearDestAccountLookup() {
        lookupHandler.removeCallbacks(pendingLookupRunnable);
        if (lookupAccountCall != null && !lookupAccountCall.isCanceled()) {
            lookupAccountCall.cancel();
        }
        lookupAccountCall = null;
        lookedUpAccountNumber = null;
        lookedUpOwnerName = null;
        if (binding != null) {
            binding.tvDestAccountOwner.setVisibility(View.GONE);
            binding.tvDestAccountOwner.setText("");
        }
    }

    private void lookupDestAccountOwner() {
        String destAcc = binding.edtDestAccount.getText() == null
            ? ""
            : binding.edtDestAccount.getText().toString().trim();
        if (destAcc.isEmpty()) {
            clearDestAccountLookup();
            binding.tilDestAccount.setError("Vui lòng nhập số tài khoản nhận");
            return;
        }

        if (lookupAccountCall != null && !lookupAccountCall.isCanceled()) {
            lookupAccountCall.cancel();
        }
        lookedUpAccountNumber = null;
        lookedUpOwnerName = null;

        binding.tvDestAccountOwner.setBackgroundResource(R.drawable.bg_pill_navy);
        binding.tvDestAccountOwner.setTextColor(ContextCompat.getColor(this, R.color.phl_navy));
        binding.tvDestAccountOwner.setText("Đang kiểm tra số tài khoản...");
        binding.tvDestAccountOwner.setVisibility(View.VISIBLE);

        lookupAccountCall = ApiClient.customerApi(this).lookupAccount(destAcc);
        lookupAccountCall.enqueue(
            new Callback<ApiResponse<Map<String, Object>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<Map<String, Object>>> c,
                    @NonNull Response<ApiResponse<Map<String, Object>>> r
                ) {
                    if (c.isCanceled() || isFinishing() || isDestroyed() || binding == null) return;
                    String current = binding.edtDestAccount.getText() == null
                        ? ""
                        : binding.edtDestAccount.getText().toString().trim();
                    if (!destAcc.equals(current) || !"INTERNAL".equals(currentMode)) return;

                    if (r.isSuccessful() && r.body() != null && r.body().data != null) {
                        Object ownerObj = r.body().data.get("ownerName");
                        String ownerName = ownerObj == null ? "" : String.valueOf(ownerObj).trim();
                        String status = r.body().data.get("status") == null
                            ? ""
                            : String.valueOf(r.body().data.get("status"));
                        lookedUpAccountNumber = destAcc;
                        lookedUpOwnerName = ownerName;
                        binding.tilDestAccount.setError(null);
                        if (!"ACTIVE".equalsIgnoreCase(status)) {
                            binding.tvDestAccountOwner.setBackgroundResource(R.drawable.bg_pill_danger);
                            binding.tvDestAccountOwner.setTextColor(
                                ContextCompat.getColor(TransferActivity.this, R.color.phl_danger)
                            );
                            binding.tvDestAccountOwner.setText(
                                "Chủ tài khoản: " + ownerName + " (Tài khoản đang khóa)"
                            );
                        } else {
                            binding.tvDestAccountOwner.setBackgroundResource(R.drawable.bg_pill_emerald);
                            binding.tvDestAccountOwner.setTextColor(
                                ContextCompat.getColor(
                                    TransferActivity.this,
                                    R.color.phl_emerald_dark
                                )
                            );
                            binding.tvDestAccountOwner.setText("✓ Chủ tài khoản: " + ownerName);
                        }
                        binding.tvDestAccountOwner.setVisibility(View.VISIBLE);
                    } else {
                        lookedUpAccountNumber = null;
                        lookedUpOwnerName = null;
                        binding.tvDestAccountOwner.setBackgroundResource(R.drawable.bg_pill_danger);
                        binding.tvDestAccountOwner.setTextColor(
                            ContextCompat.getColor(TransferActivity.this, R.color.phl_danger)
                        );
                        binding.tvDestAccountOwner.setText(
                            ApiErrors.message(
                                r,
                                "Không tìm thấy số tài khoản này trong hệ thống PHL Bank"
                            )
                        );
                        binding.tvDestAccountOwner.setVisibility(View.VISIBLE);
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<Map<String, Object>>> c,
                    @NonNull Throwable t
                ) {
                    if (c.isCanceled() || isFinishing() || isDestroyed() || binding == null) return;
                    lookedUpAccountNumber = null;
                    lookedUpOwnerName = null;
                    binding.tvDestAccountOwner.setBackgroundResource(R.drawable.bg_pill_danger);
                    binding.tvDestAccountOwner.setTextColor(
                        ContextCompat.getColor(TransferActivity.this, R.color.phl_danger)
                    );
                    binding.tvDestAccountOwner.setText(
                        "Không thể kiểm tra số tài khoản. Vui lòng thử lại."
                    );
                    binding.tvDestAccountOwner.setVisibility(View.VISIBLE);
                }
            }
        );
    }

    private void setupQuickAmountPresets() {
        binding.chipPreset100k.setOnClickListener(v -> applyPresetAmount(100_000L));
        binding.chipPreset500k.setOnClickListener(v -> applyPresetAmount(500_000L));
        binding.chipPreset1m.setOnClickListener(v -> applyPresetAmount(1_000_000L));
        binding.chipPreset5m.setOnClickListener(v -> applyPresetAmount(5_000_000L));
        binding.chipPreset15m.setOnClickListener(v -> applyPresetAmount(15_000_000L));
    }

    private void applyPresetAmount(long presetVnd) {
        binding.edtAmount.setText(String.valueOf(presetVnd));
        if (binding.edtAmount.getText() != null) {
            binding.edtAmount.setSelection(binding.edtAmount.getText().length());
        }
    }

    private void setupAmountWatcher() {
        binding.edtAmount.addTextChangedListener(
            new TextWatcher() {
                @Override
                public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

                @Override
                public void onTextChanged(CharSequence s, int start, int before, int count) {
                    binding.tilAmount.setError(null);
                    String raw = s == null ? "" : s.toString().trim();
                    if (raw.isEmpty()) {
                        binding.tvAmountFormattedPreview.setVisibility(View.GONE);
                        return;
                    }
                    try {
                        long parsed = Long.parseLong(raw);
                        if (parsed > 0) {
                            long fee = "INTERBANK".equals(currentMode) && parsed < 500_000L ? 3_300L : 0L;
                            long required = parsed + fee;
                            boolean insufficient = !"DEPOSIT".equals(currentMode) && sourceAvailableBalance < required;
                            String statusLine = insufficient
                                ? "\nCảnh báo: Số dư khả dụng không đủ (" + CurrencyUtils.formatVnd(sourceAvailableBalance) + ")"
                                : (parsed > EKYC_THRESHOLD_VND
                                    ? "\nBắt buộc: Khuôn mặt eKYC → OTP → Thực hiện"
                                    : "\nYêu cầu OTP trước khi ghi nhận giao dịch");
                            binding.tvAmountFormattedPreview.setText(
                                "= " + CurrencyUtils.formatVnd(parsed) +
                                    (fee > 0 ? " (Phí: " + CurrencyUtils.formatVnd(fee) + ")" : "") +
                                    statusLine
                            );
                            binding.tvAmountFormattedPreview.setTextColor(
                                ContextCompat.getColor(
                                    TransferActivity.this,
                                    insufficient ? R.color.phl_danger : R.color.phl_emerald_dark
                                )
                            );
                            binding.tvAmountFormattedPreview.setVisibility(View.VISIBLE);
                        } else {
                            binding.tvAmountFormattedPreview.setVisibility(View.GONE);
                        }
                    } catch (NumberFormatException e) {
                        binding.tvAmountFormattedPreview.setVisibility(View.GONE);
                    }
                }

                @Override
                public void afterTextChanged(Editable s) {}
            }
        );
    }

    private void applyMode(String mode, boolean animate) {
        currentMode = mode;
        if (animate && MotionHelper.areAnimationsEnabled(this)) {
            AutoTransition transition = new AutoTransition();
            transition.setDuration(220L);
            TransitionManager.beginDelayedTransition(binding.layoutTransferFields, transition);
        }
        binding.tilBankCode.setVisibility(
            "INTERBANK".equals(mode) ? View.VISIBLE : View.GONE
        );
        binding.tilDestAccount.setVisibility(
            "DEPOSIT".equals(mode) || "WITHDRAW".equals(mode) || "GATEWAY".equals(mode)
                ? View.GONE
                : View.VISIBLE
        );
        binding.tilDestAccount.setEndIconVisible("INTERNAL".equals(mode) && transactableAccounts.size() > 1);
        binding.btnScanQrTransfer.setVisibility(
            "INTERNAL".equals(mode) || "INTERBANK".equals(mode) ? View.VISIBLE : View.GONE
        );
        binding.tilDestName.setVisibility(
            "INTERBANK".equals(mode) || "GATEWAY".equals(mode) ? View.VISIBLE : View.GONE
        );
        if (!"INTERNAL".equals(mode)) {
            clearDestAccountLookup();
        }

        if ("GATEWAY".equals(mode)) {
            binding.tvSourceCardOverline.setText("TÀI KHOẢN THANH TOÁN CỔNG");
            binding.layoutModeContextBanner.setVisibility(View.VISIBLE);
            binding.chipGroupGatewayProvider.setVisibility(View.VISIBLE);
            binding.chipGroupChannelOption.setVisibility(View.GONE);
            binding.tvModeContextTitle.setText("Cổng thanh toán liên kết (VNPay / Stripe)");
            binding.tvModeContextDesc.setText(
                "Chọn cổng VNPay QR hoặc Stripe Card để thanh toán đơn hàng trực tiếp từ TK Thanh toán."
            );
            binding.tilDestName.setHint("Đơn vị chấp nhận thanh toán (Merchant)");
            boolean isStripe = binding.chipProviderStripe.isChecked();
            binding.edtBankCode.setText(isStripe ? "STRIPE" : "VNPAY");
            binding.edtDestName.setText(isStripe ? "PHL Global Store (Stripe)" : "Đối tác VNPay QR");
            binding.edtContent.setText(
                isStripe ? "Thanh toan quoc te qua Stripe" : "Thanh toan don hang qua VNPay QR"
            );
            binding.btnContinueTransfer.setText("Thanh toán qua VNPay / Stripe");
        } else if ("DEPOSIT".equals(mode)) {
            binding.tvSourceCardOverline.setText("TÀI KHOẢN NHẬN NẠP TIỀN (CHẠM ĐỂ ĐỔI)");
            binding.layoutModeContextBanner.setVisibility(View.VISIBLE);
            binding.chipGroupGatewayProvider.setVisibility(View.GONE);
            binding.chipGroupChannelOption.setVisibility(View.VISIBLE);
            binding.chipChannelPrimary.setText("Nạp tại quầy PHL");
            binding.chipChannelSecondary.setText("Từ NH liên kết");
            binding.tvModeContextTitle.setText("Nạp tiền vào tài khoản (Checking / Savings)");
            binding.tvModeContextDesc.setText(
                "Hỗ trợ nạp tiền vào Tài khoản Thanh toán hoặc Tài khoản Tiết kiệm đã chọn ở trên."
            );
            binding.edtContent.setText(
                binding.chipChannelPrimary.isChecked()
                    ? "Nap tien mat tai quay PHL"
                    : "Nap tien tu ngan hang lien ket"
            );
            binding.btnContinueTransfer.setText("Tiếp tục nạp tiền");
        } else if ("WITHDRAW".equals(mode)) {
            binding.tvSourceCardOverline.setText("TÀI KHOẢN RÚT TIỀN (CHẠM ĐỂ ĐỔI)");
            binding.layoutModeContextBanner.setVisibility(View.VISIBLE);
            binding.chipGroupGatewayProvider.setVisibility(View.GONE);
            binding.chipGroupChannelOption.setVisibility(View.VISIBLE);
            binding.chipChannelPrimary.setText("Rút tại quầy PHL");
            binding.chipChannelSecondary.setText("Rút tại ATM PHL");
            binding.tvModeContextTitle.setText("Rút tiền từ tài khoản (Checking / Savings)");
            binding.tvModeContextDesc.setText(
                "Rút tiền trực tiếp từ Tài khoản Thanh toán hoặc Tiết kiệm, bảo vệ bằng PIN & OTP."
            );
            binding.edtContent.setText(
                binding.chipChannelPrimary.isChecked()
                    ? "Rut tien mat tai quay PHL"
                    : "Rut tien mat tai ATM PHL"
            );
            binding.btnContinueTransfer.setText("Tiếp tục rút tiền");
        } else {
            binding.tvSourceCardOverline.setText("TÀI KHOẢN NGUỒN");
            binding.layoutModeContextBanner.setVisibility(View.GONE);
            binding.tilDestName.setHint("Tên người nhận / Đơn vị");
            if ("INTERBANK".equals(mode)) {
                binding.edtBankCode.setText("VCB");
            }
            binding.btnContinueTransfer.setText("Tiếp tục xác nhận");
        }

        if (("INTERBANK".equals(mode) || "GATEWAY".equals(mode)) && "SAVINGS".equalsIgnoreCase(sourceAccountType)) {
            for (CustomerModels.BankAccountItem account : transactableAccounts) {
                if ("CHECKING".equalsIgnoreCase(account.accountType)) {
                    selectSourceAccount(account);
                    Toast.makeText(
                        this,
                        "Chuyển liên ngân hàng / cổng thanh toán sử dụng TK Thanh toán",
                        Toast.LENGTH_SHORT
                    ).show();
                    break;
                }
            }
        }
    }

    private void openConfirmBottomSheet() {
        String amountStr =
            binding.edtAmount.getText() == null
                ? ""
                : binding.edtAmount.getText().toString().trim();
        if (amountStr.isEmpty()) {
            binding.tilAmount.setError("Vui lòng nhập số tiền");
            MotionHelper.shakeError(binding.tilAmount);
            Toast.makeText(this, "Vui lòng nhập số tiền", Toast.LENGTH_SHORT).show();
            return;
        }
        final long amount;
        try {
            amount = Long.parseLong(amountStr);
        } catch (NumberFormatException e) {
            binding.tilAmount.setError("Số tiền không hợp lệ");
            MotionHelper.shakeError(binding.tilAmount);
            Toast.makeText(this, "Số tiền không hợp lệ", Toast.LENGTH_SHORT).show();
            return;
        }
        if (amount <= 0) {
            binding.tilAmount.setError("Số tiền phải lớn hơn 0");
            MotionHelper.shakeError(binding.tilAmount);
            Toast.makeText(this, "Số tiền phải lớn hơn 0", Toast.LENGTH_SHORT).show();
            return;
        }

        String destAcc =
            binding.edtDestAccount.getText() == null
                ? ""
                : binding.edtDestAccount.getText().toString().trim();
        String destName =
            binding.edtDestName.getText() == null
                ? ""
                : binding.edtDestName.getText().toString().trim();
        String bankCode =
            binding.edtBankCode.getText() == null
                ? ""
                : binding.edtBankCode.getText().toString().trim();
        String content =
            binding.edtContent.getText() == null
                ? ""
                : binding.edtContent.getText().toString().trim();

        if (sourceAccount == null || sourceAccount.isEmpty()) {
            Toast.makeText(
                this,
                "Chưa tải được tài khoản nguồn. Vui lòng mở lại màn hình.",
                Toast.LENGTH_LONG
            ).show();
            return;
        }
        if (!"DEPOSIT".equals(currentMode)) {
            long fee = "INTERBANK".equals(currentMode) && amount < 500_000L ? 3_300L : 0L;
            long required = amount + fee;
            if (sourceAvailableBalance < required) {
                String msg = "Số dư khả dụng không đủ (" +
                    CurrencyUtils.formatVnd(sourceAvailableBalance) +
                    ", cần " + CurrencyUtils.formatVnd(required) + ")";
                binding.tilAmount.setError(msg);
                MotionHelper.shakeError(binding.tilAmount);
                Toast.makeText(this, "Số dư tài khoản không đủ", Toast.LENGTH_LONG).show();
                return;
            }
        }
        if (
            ("INTERNAL".equals(currentMode) || "INTERBANK".equals(currentMode)) &&
            destAcc.length() < 6
        ) {
            binding.tilDestAccount.setError("Nhập số tài khoản người nhận hợp lệ");
            return;
        }
        verifiedEkycToken = null;
        verifiedUntil = 0;
        otpRequested = false;
        final String idempotencyKey = UUID.randomUUID().toString();
        final boolean requiresEkyc = amount > EKYC_THRESHOLD_VND;

        BottomSheetDialog sheet = new BottomSheetDialog(
            new ContextThemeWrapper(this, R.style.Theme_PHLBanking)
        );
        BottomSheetTransferConfirmBinding sheetBinding = BottomSheetTransferConfirmBinding.inflate(
            LayoutInflater.from(sheet.getContext())
        );
        activeSheetBinding = sheetBinding;
        activeIntent = buildIntent(amount, destAcc, destName, bankCode, content, idempotencyKey);
        sheetBinding.btnExecuteTransaction.setEnabled(false);
        sheetBinding.btnSendOtp.setEnabled(!requiresEkyc);
        sheetBinding.edtConfirmOtp.setEnabled(!requiresEkyc);
        sheetBinding.tvSecurityProgress.setText(
            requiresEkyc
                ? "Bắt buộc: 1 · Chụp và đối chiếu khuôn mặt → 2 · OTP → 3 · Thực hiện"
                : "Giao dịch không quá 10 triệu: gửi và nhập OTP. Bạn có thể kiểm tra eKYC tại Cá nhân → Bảo mật."
        );
        sheet.setContentView(sheetBinding.getRoot());
        sheet.setOnDismissListener(d -> {
            activeSheetBinding = null;
            activeIntent = null;
            verifiedEkycToken = null;
            otpRequested = false;
        });

        sheet.setOnShowListener(d -> {
            FrameLayout bottomSheet = sheet.findViewById(
                com.google.android.material.R.id.design_bottom_sheet
            );
            if (bottomSheet != null) {
                bottomSheet.setBackgroundResource(android.R.color.transparent);
                BottomSheetBehavior<FrameLayout> behavior = BottomSheetBehavior.from(bottomSheet);
                behavior.setSkipCollapsed(true);
                behavior.setState(BottomSheetBehavior.STATE_EXPANDED);
            }
            MotionHelper.staggerEntrance(
                sheetBinding.layoutSheetHeader,
                sheetBinding.cardConfirmSummary,
                sheetBinding.boxEkycStep,
                sheetBinding.layoutOtpRow,
                sheetBinding.btnExecuteTransaction
            );
        });

        MotionHelper.applyTactilePress(
            sheetBinding.btnVerifyEkyc,
            sheetBinding.btnSendOtp,
            sheetBinding.btnExecuteTransaction
        );

        String modeLabel = "DEPOSIT".equals(currentMode)
            ? "Nạp tiền vào tài khoản"
            : ("WITHDRAW".equals(currentMode)
                ? "Rút tiền từ tài khoản"
                : ("GATEWAY".equals(currentMode)
                    ? "Thanh toán cổng " + ("STRIPE".equalsIgnoreCase(bankCode) ? "Stripe" : "VNPay")
                    : ("INTERBANK".equals(currentMode) ? "Chuyển khoản Napas 24/7" : "Chuyển khoản nội bộ PHL")));
        String accountLabel = "DEPOSIT".equals(currentMode) ? "Tài khoản nhận: " : "Tài khoản nguồn: ";
        String summary =
            "Loại giao dịch: " +
            modeLabel +
            "\n" +
            accountLabel +
            sourceAccount +
            "\n" +
            ("GATEWAY".equals(currentMode) && !destName.isEmpty()
                ? "Đơn vị thanh toán: " + destName + "\n"
                : "") +
            (!destAcc.isEmpty() && binding.tilDestAccount.getVisibility() == View.VISIBLE
                ? "Tài khoản nhận: " + destAcc + "\n"
                : "") +
            ("INTERNAL".equals(currentMode) &&
                destAcc.equals(lookedUpAccountNumber) &&
                lookedUpOwnerName != null &&
                !lookedUpOwnerName.isEmpty()
                ? "Chủ tài khoản nhận: " + lookedUpOwnerName + "\n"
                : "") +
            "Số tiền: " +
            CurrencyUtils.formatVnd(amount) +
            "\n" +
            "Nội dung: " +
            content;
        sheetBinding.tvConfirmSummary.setText(summary);

        if (requiresEkyc) {
            sheetBinding.boxEkycStep.setVisibility(View.VISIBLE);
            sheetBinding.btnVerifyEkyc.setOnClickListener(v -> {
                verifiedEkycToken = null;
                otpRequested = false;
                sheetBinding.btnSendOtp.setEnabled(false);
                sheetBinding.edtConfirmOtp.setEnabled(false);
                sheetBinding.btnExecuteTransaction.setEnabled(false);
                sheetBinding.edtConfirmOtp.setText("");
                Intent camera = new Intent(this, FaceEkycActivity.class);
                camera.putExtra(
                    FaceEkycActivity.EXTRA_INTENT_JSON,
                    new Gson().toJson(activeIntent)
                );
                ekycLauncher.launch(camera);
                MotionHelper.applyActivityTransition(this);
            });
        }

        sheetBinding.btnSendOtp.setOnClickListener(v -> requestTransactionOtp(sheetBinding));
        sheetBinding.btnExecuteTransaction.setOnClickListener(v -> {
            if (requiresEkyc && !hasValidEkyc()) {
                MotionHelper.shakeError(sheetBinding.boxEkycStep);
                Toast.makeText(
                    this,
                    "Vui lòng hoàn tất xác minh eKYC trước",
                    Toast.LENGTH_SHORT
                ).show();
                return;
            }
            String otp =
                sheetBinding.edtConfirmOtp.getText() == null
                    ? ""
                    : sheetBinding.edtConfirmOtp.getText().toString().trim();
            if (otp.length() != 6) {
                MotionHelper.shakeError(sheetBinding.edtConfirmOtp);
                Toast.makeText(this, "Vui lòng nhập đủ 6 số OTP", Toast.LENGTH_SHORT).show();
                return;
            }
            vn.edu.tdtu.phlbanking.ui.common.PinDialogHelper.requirePin(
                this,
                "Xác nhận giao dịch " + CurrencyUtils.formatVnd(amount),
                pin -> executeTransaction(
                    sheet,
                    sheetBinding,
                    amount,
                    destAcc,
                    destName,
                    bankCode,
                    content,
                    idempotencyKey,
                    otp
                )
            );
        });

        sheet.show();
    }

    private boolean hasValidEkyc() {
        return (
            verifiedEkycToken != null && android.os.SystemClock.elapsedRealtime() < verifiedUntil
        );
    }

    private Map<String, Object> buildIntent(
        long amount,
        String destAcc,
        String destName,
        String bankCode,
        String content,
        String key
    ) {
        Map<String, Object> value = new HashMap<>();
        value.put("operation", currentMode);
        value.put("amount", amount);
        value.put("idempotencyKey", key);
        if ("DEPOSIT".equals(currentMode) || "WITHDRAW".equals(currentMode)) value.put(
            "accountNumber",
            sourceAccount
        );
        else value.put("fromAccountNumber", sourceAccount);
        if ("INTERNAL".equals(currentMode) || "INTERBANK".equals(currentMode)) {
            value.put("toAccountNumber", destAcc);
            value.put("content", content);
        }
        if ("INTERBANK".equals(currentMode)) {
            value.put("toBankCode", bankCode);
            value.put("toAccName", destName);
        }
        if ("GATEWAY".equals(currentMode)) {
            value.put("provider", "STRIPE".equalsIgnoreCase(bankCode) ? "STRIPE" : "VNPAY");
            value.put("merchantName", destName);
            value.put("orderInfo", content);
        }
        return value;
    }

    private void loadSourceAccount() {
        ApiClient.customerApi(this).getAccounts().enqueue(
            new Callback<ApiResponse<List<CustomerModels.BankAccountItem>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<List<CustomerModels.BankAccountItem>>> call,
                    @NonNull Response<ApiResponse<List<CustomerModels.BankAccountItem>>> response
                ) {
                    if (isFinishing() || isDestroyed()) return;
                    if (
                        response.isSuccessful() &&
                        response.body() != null &&
                        response.body().data != null
                    ) {
                        transactableAccounts.clear();
                        CustomerModels.BankAccountItem matched = null;
                        CustomerModels.BankAccountItem fallbackChecking = null;
                        for (CustomerModels.BankAccountItem account : response.body().data) {
                            if (
                                ("CHECKING".equalsIgnoreCase(account.accountType) ||
                                    "SAVINGS".equalsIgnoreCase(account.accountType)) &&
                                "ACTIVE".equalsIgnoreCase(account.status)
                            ) {
                                transactableAccounts.add(account);
                                if (sourceAccount.equals(account.accountNumber)) {
                                    matched = account;
                                }
                                if (fallbackChecking == null && "CHECKING".equalsIgnoreCase(account.accountType)) {
                                    fallbackChecking = account;
                                }
                            }
                        }
                        CustomerModels.BankAccountItem chosen = matched != null
                            ? matched
                            : (fallbackChecking != null
                                ? fallbackChecking
                                : (transactableAccounts.isEmpty() ? null : transactableAccounts.get(0)));
                        if (chosen != null) {
                            selectSourceAccount(chosen);
                            binding.btnContinueTransfer.setEnabled(true);
                            binding.tilDestAccount.setEndIconVisible(
                                "INTERNAL".equals(currentMode) && transactableAccounts.size() > 1
                            );
                            return;
                        }
                    }
                    if (sourceAccount.isEmpty()) {
                        binding.tvSourceAccountInfo.setText(
                            "Không tải được tài khoản nguồn. Vui lòng đăng nhập lại hoặc thử lại sau."
                        );
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<List<CustomerModels.BankAccountItem>>> call,
                    @NonNull Throwable error
                ) {
                    if (!isFinishing() && !isDestroyed() && sourceAccount.isEmpty()) {
                        binding.tvSourceAccountInfo.setText(
                            "Mất kết nối khi tải tài khoản nguồn. Không thể giao dịch."
                        );
                    }
                }
            }
        );
    }

    private void selectSourceAccount(@NonNull CustomerModels.BankAccountItem account) {
        sourceAccount = account.accountNumber == null ? "" : account.accountNumber;
        sourceAccountType = account.accountType == null ? "CHECKING" : account.accountType;
        sourceAvailableBalance = account.availableBalance;
        updateSourceAccountDisplay();
    }

    private void updateSourceAccountDisplay() {
        String typeLabel = "SAVINGS".equalsIgnoreCase(sourceAccountType)
            ? "TK Tiết kiệm"
            : "TK Thanh toán";
        String switchHint = transactableAccounts.size() > 1 ? "\nChạm để đổi tài khoản nguồn" : "";
        binding.tvSourceAccountInfo.setText(
            typeLabel + ": " + sourceAccount + " · Khả dụng: " +
                CurrencyUtils.formatVnd(sourceAvailableBalance) + switchHint
        );
    }

    private void showSourceAccountPicker() {
        if (transactableAccounts.size() <= 1) return;
        String[] labels = new String[transactableAccounts.size()];
        for (int i = 0; i < transactableAccounts.size(); i++) {
            CustomerModels.BankAccountItem acc = transactableAccounts.get(i);
            String typeLabel = "SAVINGS".equalsIgnoreCase(acc.accountType)
                ? "TK Tiết kiệm"
                : "TK Thanh toán";
            labels[i] = typeLabel + " · " + acc.accountNumber + " (" +
                CurrencyUtils.formatVnd(acc.availableBalance) + ")";
        }
        new androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("Chọn tài khoản nguồn")
            .setItems(labels, (dialog, which) -> {
                CustomerModels.BankAccountItem picked = transactableAccounts.get(which);
                if (
                    ("INTERBANK".equals(currentMode) || "GATEWAY".equals(currentMode)) &&
                    "SAVINGS".equalsIgnoreCase(picked.accountType)
                ) {
                    Toast.makeText(
                        this,
                        "Chuyển liên ngân hàng / cổng thanh toán chỉ hỗ trợ TK Thanh toán",
                        Toast.LENGTH_SHORT
                    ).show();
                    return;
                }
                selectSourceAccount(picked);
            })
            .show();
    }

    private void showDestAccountPicker() {
        List<CustomerModels.BankAccountItem> candidates = new ArrayList<>();
        for (CustomerModels.BankAccountItem acc : transactableAccounts) {
            if (!sourceAccount.equals(acc.accountNumber)) {
                candidates.add(acc);
            }
        }
        if (candidates.isEmpty()) {
            Toast.makeText(this, "Không có tài khoản khác của bạn để chọn", Toast.LENGTH_SHORT).show();
            return;
        }
        String[] labels = new String[candidates.size()];
        for (int i = 0; i < candidates.size(); i++) {
            CustomerModels.BankAccountItem acc = candidates.get(i);
            String typeLabel = "SAVINGS".equalsIgnoreCase(acc.accountType)
                ? "TK Tiết kiệm"
                : "TK Thanh toán";
            labels[i] = typeLabel + " · " + acc.accountNumber + " (" +
                CurrencyUtils.formatVnd(acc.availableBalance) + ")";
        }
        new androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("Chọn tài khoản nhận của tôi")
            .setItems(labels, (dialog, which) -> {
                CustomerModels.BankAccountItem picked = candidates.get(which);
                binding.edtDestAccount.setText(picked.accountNumber);
                if ("SAVINGS".equalsIgnoreCase(picked.accountType)) {
                    binding.edtContent.setText("Nap tien tu TK chinh vao TK tiet kiem");
                } else if ("SAVINGS".equalsIgnoreCase(sourceAccountType)) {
                    binding.edtContent.setText("Rut tien tu TK tiet kiem ve TK chinh");
                }
            })
            .show();
    }

    private void requestTransactionOtp(BottomSheetTransferConfirmBinding sheetBinding) {
        if (activeIntent == null) return;
        Number amount = (Number) activeIntent.get("amount");
        if (amount.longValue() > EKYC_THRESHOLD_VND && !hasValidEkyc()) {
            sheetBinding.btnExecuteTransaction.setEnabled(false);
            sheetBinding.tvSecurityProgress.setText(
                "Cần xác minh lại khuôn mặt trước khi gửi OTP."
            );
            return;
        }
        Map<String, Object> body = new HashMap<>();
        body.put("otpType", "TRANSACTION");
        body.put("intent", activeIntent);
        if (verifiedEkycToken != null) body.put("ekycToken", verifiedEkycToken);
        sheetBinding.btnSendOtp.setEnabled(false);
        sheetBinding.btnExecuteTransaction.setEnabled(false);
        otpRequested = false;
        ApiClient.customerApi(this).requestOtp(body).enqueue(
            new Callback<ApiResponse<Map<String, Object>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<Map<String, Object>>> call,
                    @NonNull Response<ApiResponse<Map<String, Object>>> response
                ) {
                    if (
                        isFinishing() || isDestroyed() || activeSheetBinding != sheetBinding
                    ) return;
                    sheetBinding.btnSendOtp.setEnabled(true);
                    if (
                        response.isSuccessful() &&
                        response.body() != null &&
                        response.body().data != null
                    ) {
                        otpRequested = true;
                        sheetBinding.btnExecuteTransaction.setEnabled(true);
                        Map<String, Object> data = response.body().data;
                        Object preview = otpPreview(data);
                        Object expires = data.get("expiresInSeconds");
                        String serverMessage = response.body().message;
                        String banner;
                        if (preview != null) {
                            banner = "MÔI TRƯỜNG DEV · OTP: " + preview +
                                (expires == null ? "" : " · Hiệu lực " + expires + " giây") +
                                ". Hãy nhập mã bên dưới.";
                        } else {
                            Object maskedEmail = data.get("maskedEmail");
                            banner = maskedEmail != null && !String.valueOf(maskedEmail).trim().isEmpty()
                                ? "Mã OTP đã được gửi tới email " + maskedEmail + ". Nhập đủ 6 số để tiếp tục."
                                : (serverMessage == null || serverMessage.trim().isEmpty()
                                    ? "Mã OTP đã được gửi tới email đăng ký. Nhập đủ 6 số để tiếp tục."
                                    : serverMessage.trim());
                        }
                        sheetBinding.tvOtpBanner.setText(banner);
                        sheetBinding.tvOtpBanner.setVisibility(View.VISIBLE);
                        sheetBinding.tvSecurityProgress.setText("OTP đã được yêu cầu. Nhập mã để tiếp tục.");
                        Toast.makeText(getApplicationContext(), banner, Toast.LENGTH_LONG).show();
                    } else sheetBinding.tvSecurityProgress.setText(
                        ApiErrors.message(response, "Không gửi được OTP.")
                    );
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<Map<String, Object>>> call,
                    @NonNull Throwable error
                ) {
                    if (
                        isFinishing() || isDestroyed() || activeSheetBinding != sheetBinding
                    ) return;
                    sheetBinding.btnSendOtp.setEnabled(true);
                    sheetBinding.tvSecurityProgress.setText(
                        "Không gửi được OTP. Vui lòng thử lại."
                    );
                }
            }
        );
    }

    private Object otpPreview(Map<String, Object> data) {
        for (String key : new String[] { "debugOtp", "otpCode", "otp", "devOtpPreview" }) {
            Object value = data.get(key);
            if (value != null && !String.valueOf(value).trim().isEmpty()) return value;
        }
        return null;
    }

    private void executeTransaction(
        BottomSheetDialog sheet,
        BottomSheetTransferConfirmBinding sheetBinding,
        long amount,
        String destAcc,
        String destName,
        String bankCode,
        String content,
        String idempotencyKey,
        String otp
    ) {
        if (!otpRequested || activeIntent == null) return;
        sheetBinding.btnExecuteTransaction.setEnabled(false);

        Map<String, Object> body = new HashMap<>();
        body.put("amount", amount);
        body.put("idempotencyKey", idempotencyKey);
        body.put("otpCode", otp);
        if (verifiedEkycToken != null) {
            body.put("ekycToken", verifiedEkycToken);
        }

        Call<ApiResponse<CustomerModels.TransactionResult>> call;
        if ("INTERNAL".equals(currentMode)) {
            body.put("fromAccountNumber", sourceAccount);
            body.put("toAccountNumber", destAcc);
            body.put("content", content);
            call = ApiClient.customerApi(this).internalTransfer(body);
        } else if ("INTERBANK".equals(currentMode)) {
            body.put("fromAccountNumber", sourceAccount);
            body.put("toBankCode", bankCode);
            body.put("toAccountNumber", destAcc);
            body.put("toAccName", destName);
            body.put("content", content);
            call = ApiClient.customerApi(this).interbankTransfer(body);
        } else if ("GATEWAY".equals(currentMode)) {
            body.put("fromAccountNumber", sourceAccount);
            body.put("provider", "STRIPE".equalsIgnoreCase(bankCode) ? "STRIPE" : "VNPAY");
            body.put("merchantName", destName);
            body.put("orderInfo", content);
            call = ApiClient.customerApi(this).gatewayPay(body);
        } else if ("DEPOSIT".equals(currentMode)) {
            body.put("accountNumber", sourceAccount);
            call = ApiClient.customerApi(this).deposit(body);
        } else {
            body.put("accountNumber", sourceAccount);
            call = ApiClient.customerApi(this).withdraw(body);
        }

        call.enqueue(
            new Callback<ApiResponse<CustomerModels.TransactionResult>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<CustomerModels.TransactionResult>> call,
                    @NonNull Response<ApiResponse<CustomerModels.TransactionResult>> response
                ) {
                    if (isFinishing() || isDestroyed()) return;
                    sheetBinding.btnExecuteTransaction.setEnabled(true);
                    if (
                        response.isSuccessful() &&
                        response.body() != null &&
                        response.body().data != null
                    ) {
                        if (sheet.isShowing()) {
                            sheet.dismiss();
                        }
                        loadSourceAccount();
                        BankNotificationHelper.syncAndShowNewNotifications(TransferActivity.this);
                        CustomerModels.TransactionRecord tx = response.body().data.transaction;
                        if (tx != null) {
                            ReceiptDialogHelper.showReceipt(
                                TransferActivity.this,
                                tx.traceId,
                                tx.type,
                                tx.amount,
                                tx.fee,
                                tx.toAccName,
                                tx.content,
                                tx.createdAt
                            );
                        }
                    } else {
                        MotionHelper.shakeError(sheetBinding.btnExecuteTransaction);
                        String errMsg = ApiErrors.message(response, "Giao dịch thất bại");
                        Toast.makeText(TransferActivity.this, errMsg, Toast.LENGTH_LONG).show();
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<CustomerModels.TransactionResult>> call,
                    @NonNull Throwable t
                ) {
                    if (isFinishing() || isDestroyed()) return;
                    sheetBinding.btnExecuteTransaction.setEnabled(true);
                    Toast.makeText(
                        TransferActivity.this,
                        "Lỗi kết nối máy chủ",
                        Toast.LENGTH_SHORT
                    ).show();
                }
            }
        );
    }
}
