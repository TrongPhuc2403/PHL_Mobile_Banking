package vn.edu.tdtu.phlbanking.ui.customer;

import android.animation.Animator;
import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.Fragment;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.local.SessionManager;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.DialogCreateVirtualCardBinding;
import vn.edu.tdtu.phlbanking.databinding.FragmentCustomerHomeBinding;
import vn.edu.tdtu.phlbanking.databinding.ItemHistoryRowBinding;
import vn.edu.tdtu.phlbanking.ui.auth.LoginActivity;
import vn.edu.tdtu.phlbanking.ui.common.ApiErrors;
import vn.edu.tdtu.phlbanking.ui.common.MotionHelper;
import vn.edu.tdtu.phlbanking.ui.common.PinDialogHelper;
import vn.edu.tdtu.phlbanking.utils.CurrencyUtils;

public class CustomerHomeFragment extends Fragment {

    private FragmentCustomerHomeBinding binding;
    private boolean balanceHidden = false;
    private boolean hasAnimatedInitialBalance = false;
    private long latestAvailableBalance = 0L;
    private long lastDisplayedBalance = 0L;
    private String primaryCheckingAccount = "";
    private final List<CustomerModels.HistoryItem> historyRows = new ArrayList<>();
    private final List<CustomerModels.BankAccountItem> cardEligibleAccounts = new ArrayList<>();
    private final List<CustomerModels.VirtualCardItem> virtualCards = new ArrayList<>();
    private int selectedCardIndex = 0;
    private HistoryAdapter historyAdapter;
    private int animatedRowsCount = 0;

    @Nullable
    @Override
    public View onCreateView(
        @NonNull LayoutInflater inflater,
        @Nullable ViewGroup container,
        @Nullable Bundle savedInstanceState
    ) {
        binding = FragmentCustomerHomeBinding.inflate(inflater, container, false);
        animatedRowsCount = 0;
        SessionManager session = new SessionManager(requireContext());
        binding.tvHomeGreeting.setText("Xin chào, " + session.getFullName());

        historyAdapter = new HistoryAdapter();
        binding.rvRecentHistory.setLayoutManager(new LinearLayoutManager(requireContext()));
        binding.rvRecentHistory.setAdapter(historyAdapter);

        MotionHelper.applyTactilePress(
            binding.btnQuickTransfer,
            binding.btnQuickQr,
            binding.btnQuickDepositWithdraw,
            binding.btnQuickGateway,
            binding.btnQuickBills,
            binding.btnQuickTopup,
            binding.btnQuickBranches,
            binding.btnQuickAi,
            binding.cardHomeSavings,
            binding.cardHomeMortgage,
            binding.btnToggleBalance
        );
        MotionHelper.staggerEntrance(
            binding.cardHomePrestige,
            binding.layoutHomePortfolio,
            binding.cardHomeQuickActions,
            binding.cardHomeVirtualCardSection,
            binding.cardHomeCashflow,
            binding.layoutHomeHistorySection
        );

        binding.btnToggleBalance.setOnClickListener(v -> {
            balanceHidden = !balanceHidden;
            renderBalance(false);
        });

        binding.btnHomeEkyc.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).selectTab(R.id.tab_cust_profile)
        );
        binding.cardHomeSavings.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).openAccounts(CustomerAccountsFragment.Section.SAVINGS)
        );
        binding.cardHomeMortgage.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).openAccounts(CustomerAccountsFragment.Section.MORTGAGE)
        );
        binding.tvHomeSeeAllHistory.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).openAccounts(CustomerAccountsFragment.Section.HISTORY)
        );
        binding.btnQuickTransfer.setOnClickListener(v -> openTransfer("INTERNAL"));
        binding.btnQuickQr.setOnClickListener(v -> openTransfer("INTERNAL"));
        binding.btnQuickDepositWithdraw.setOnClickListener(v -> openTransfer("DEPOSIT"));
        binding.btnQuickGateway.setOnClickListener(v -> {
            startActivity(new Intent(requireContext(), TransactionStatsActivity.class));
            MotionHelper.applyActivityTransition(requireActivity());
        });
        binding.btnQuickBills.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).openUtilities(CustomerUtilitiesFragment.Mode.BILL_PAYMENT)
        );
        binding.btnQuickTopup.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).openUtilities(CustomerUtilitiesFragment.Mode.TOPUP)
        );
        binding.btnQuickBranches.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).selectTab(R.id.tab_cust_explore)
        );
        binding.btnQuickAi.setOnClickListener(v ->
            ((CustomerMainActivity) requireActivity()).selectTab(R.id.tab_cust_explore)
        );
        binding.btnCreateVirtualCardEmpty.setOnClickListener(v -> openCreateVirtualCardDialog());
        binding.btnAddAnotherCard.setOnClickListener(v -> openCreateVirtualCardDialog());
        binding.cardVirtualPreviewFace.setOnClickListener(v -> openSelectedCardDetailWithPin());
        binding.btnToggleCardSecrets.setOnClickListener(v -> openSelectedCardDetailWithPin());
        binding.btnSwitchVirtualCard.setOnClickListener(v -> {
            if (virtualCards.size() > 1) {
                selectedCardIndex = (selectedCardIndex + 1) % virtualCards.size();
                renderVirtualCard();
            }
        });
        binding.btnLockVirtualCard.setOnClickListener(v -> toggleCardStatus());
        binding.btnPayWithVirtualCard.setOnClickListener(v -> {
            if (virtualCards.isEmpty()) return;
            CustomerModels.VirtualCardItem card = virtualCards.get(
                Math.min(selectedCardIndex, virtualCards.size() - 1)
            );
            if (!"ACTIVE".equalsIgnoreCase(card.status)) {
                Toast.makeText(
                    requireContext(),
                    "Thẻ đang bị khóa. Vui lòng mở khóa trước khi thanh toán.",
                    Toast.LENGTH_SHORT
                ).show();
                return;
            }
            ((CustomerMainActivity) requireActivity()).openUtilities(
                CustomerUtilitiesFragment.Mode.ALL
            );
        });

        return binding.getRoot();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (binding != null) {
            MotionHelper.startShimmerSweep(binding.viewHomeShimmer);
        }
        loadAccountsAndHistory();
        loadVirtualCards();
        loadEkycStatus();
    }

    @Override
    public void onDestroyView() {
        if (binding != null) {
            MotionHelper.stopShimmer(binding.viewHomeShimmer);
            cancelBalanceAnimators();
        }
        binding = null;
        super.onDestroyView();
    }

    private void loadEkycStatus() {
        if (!isAdded() || binding == null) return;
        ApiClient.customerApi(requireContext()).getEkycStatus().enqueue(
            new Callback<ApiResponse<Map<String, Object>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<Map<String, Object>>> call,
                    @NonNull Response<ApiResponse<Map<String, Object>>> response
                ) {
                    if (!isAdded() || binding == null) return;
                    if (
                        response.isSuccessful() &&
                        response.body() != null &&
                        response.body().data != null
                    ) {
                        boolean enrolled = Boolean.TRUE.equals(
                            response.body().data.get("enrolled")
                        );
                        binding.btnHomeEkyc.setText(
                            enrolled
                                ? "✓ Đã có ảnh gốc eKYC · Xem bảo mật"
                                : "Chưa đăng ký sinh trắc học · Đăng ký ngay"
                        );
                    } else binding.btnHomeEkyc.setText(
                        "Không tải được trạng thái eKYC · Xem hồ sơ"
                    );
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<Map<String, Object>>> call,
                    @NonNull Throwable error
                ) {
                    if (binding != null) binding.btnHomeEkyc.setText(
                        "Mất kết nối eKYC · Xem hồ sơ"
                    );
                }
            }
        );
    }

    private void openTransfer(String mode) {
        Intent intent = new Intent(requireContext(), TransferActivity.class);
        intent.putExtra(TransferActivity.EXTRA_MODE, mode);
        intent.putExtra(TransferActivity.EXTRA_SOURCE_ACC, primaryCheckingAccount);
        intent.putExtra(TransferActivity.EXTRA_AVAILABLE_BAL, latestAvailableBalance);
        startActivity(intent);
        MotionHelper.applyActivityTransition(requireActivity());
    }

    private boolean isSessionRedirected = false;

    private void handleSessionExpired() {
        if (isSessionRedirected || !isAdded() || getContext() == null) {
            return;
        }
        isSessionRedirected = true;
        new SessionManager(requireContext()).clearSession();
        Toast.makeText(
            requireContext(),
            "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại",
            Toast.LENGTH_SHORT
        ).show();
        Intent intent = new Intent(requireContext(), LoginActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(intent);
        if (getActivity() != null) {
            MotionHelper.applyActivityTransition(getActivity());
        }
    }

    private void loadAccountsAndHistory() {
        ApiClient.customerApi(requireContext()).getAccounts().enqueue(
            new Callback<ApiResponse<List<CustomerModels.BankAccountItem>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<List<CustomerModels.BankAccountItem>>> call,
                    @NonNull Response<ApiResponse<List<CustomerModels.BankAccountItem>>> response
                ) {
                    if (!isAdded() || binding == null) {
                        return;
                    }
                    if (response.code() == 401) {
                        handleSessionExpired();
                        return;
                    }
                    if (!response.isSuccessful() || response.body() == null) {
                        return;
                    }
                    List<CustomerModels.BankAccountItem> items = response.body().data;
                    cardEligibleAccounts.clear();
                    if (items != null) {
                        long savingsTotal = 0L;
                        Double savingsRate = null;
                        long mortgageRemaining = 0L;
                        String mortgageCycle = null;
                        for (CustomerModels.BankAccountItem acc : items) {
                            if (
                                ("CHECKING".equalsIgnoreCase(acc.accountType) ||
                                    "SAVINGS".equalsIgnoreCase(acc.accountType)) &&
                                "ACTIVE".equalsIgnoreCase(acc.status)
                            ) {
                                cardEligibleAccounts.add(acc);
                            }
                            if ("CHECKING".equalsIgnoreCase(acc.accountType)) {
                                primaryCheckingAccount = acc.accountNumber;
                                latestAvailableBalance = acc.availableBalance;
                                binding.tvHomeAccountNo.setText(
                                    "TK Thanh toán: " + acc.accountNumber
                                );
                                renderBalance(true);
                            } else if ("SAVINGS".equalsIgnoreCase(acc.accountType)) {
                                savingsTotal += acc.currentBalance;
                                if (savingsRate == null && acc.savingsInterestRate != null) {
                                    savingsRate = acc.savingsInterestRate;
                                }
                            } else if ("MORTGAGE".equalsIgnoreCase(acc.accountType)) {
                                mortgageRemaining += acc.remainingPrincipal != null
                                    ? acc.remainingPrincipal
                                    : acc.currentBalance;
                                if (mortgageCycle == null && acc.repaymentCycle != null) {
                                    mortgageCycle = acc.repaymentCycle;
                                }
                            }
                        }
                        binding.tvHomeSavingsBalance.setText(CurrencyUtils.formatVnd(savingsTotal));
                        binding.tvHomeSavingsRate.setText(
                            savingsRate != null
                                ? String.format(java.util.Locale.US, "Lãi suất: %.2f%%/năm", savingsRate)
                                : "Chạm xem chi tiết"
                        );
                        binding.tvHomeMortgageBalance.setText(CurrencyUtils.formatVnd(mortgageRemaining));
                        String cycleText = "MONTHLY".equalsIgnoreCase(mortgageCycle)
                            ? "Hàng tháng"
                            : ("BIWEEKLY".equalsIgnoreCase(mortgageCycle) ? "Mỗi 2 tuần" : "Chạm xem lịch");
                        binding.tvHomeMortgageCycle.setText("Chu kỳ: " + cycleText);
                    }
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<List<CustomerModels.BankAccountItem>>> call,
                    @NonNull Throwable t
                ) {}
            }
        );

        ApiClient.customerApi(requireContext()).getHistory().enqueue(
            new Callback<ApiResponse<List<CustomerModels.HistoryItem>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<List<CustomerModels.HistoryItem>>> call,
                    @NonNull Response<ApiResponse<List<CustomerModels.HistoryItem>>> response
                ) {
                    if (!isAdded() || binding == null) {
                        return;
                    }
                    if (response.code() == 401) {
                        handleSessionExpired();
                        return;
                    }
                    if (!response.isSuccessful() || response.body() == null) {
                        if (historyRows.isEmpty()) {
                            binding.tvHistoryEmpty.setText(
                                "Không thể tải lịch sử giao dịch. Chạm để thử lại."
                            );
                            binding.tvHistoryEmpty.setVisibility(View.VISIBLE);
                            binding.tvHistoryEmpty.setOnClickListener(v ->
                                loadAccountsAndHistory()
                            );
                        }
                        return;
                    }
                    historyRows.clear();
                    if (response.body().data != null) {
                        historyRows.addAll(response.body().data);
                    }
                    animatedRowsCount = 0;
                    binding.tvHistoryEmpty.setVisibility(
                        historyRows.isEmpty() ? View.VISIBLE : View.GONE
                    );
                    if (historyRows.isEmpty()) {
                        binding.tvHistoryCount.setVisibility(View.GONE);
                        binding.tvHomeCashIn.setText("+0 VNĐ");
                        binding.tvHomeCashOut.setText("-0 VNĐ");
                        binding.progressHomeCashflow.setProgress(50);
                    } else {
                        binding.tvHistoryCount.setText(historyRows.size() + " giao dịch");
                        binding.tvHistoryCount.setVisibility(View.VISIBLE);
                        long totalIn = 0L;
                        long totalOut = 0L;
                        for (CustomerModels.HistoryItem h : historyRows) {
                            if (h.changeAmount >= 0) totalIn += h.changeAmount;
                            else totalOut += Math.abs(h.changeAmount);
                        }
                        binding.tvHomeCashIn.setText("+" + CurrencyUtils.formatVnd(totalIn));
                        binding.tvHomeCashOut.setText("-" + CurrencyUtils.formatVnd(totalOut));
                        long sum = totalIn + totalOut;
                        int pct = sum > 0 ? (int) Math.round((totalIn * 100.0) / sum) : 50;
                        binding.progressHomeCashflow.setProgress(Math.max(5, Math.min(95, pct)));
                    }
                    historyAdapter.notifyDataSetChanged();
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<List<CustomerModels.HistoryItem>>> call,
                    @NonNull Throwable t
                ) {}
            }
        );
    }

    private void cancelBalanceAnimators() {
        if (binding == null) {
            return;
        }
        Object counterTag = binding.tvHomeBalance.getTag(R.id.phl_tag_counter_anim);
        if (counterTag instanceof Animator) {
            ((Animator) counterTag).cancel();
            binding.tvHomeBalance.setTag(R.id.phl_tag_counter_anim, null);
        }
        binding.tvHomeBalance.animate().cancel();
        binding.tvHomeBalance.setAlpha(1f);
        binding.btnToggleBalance.animate().cancel();
        binding.btnToggleBalance.setAlpha(1f);
    }

    private void renderBalance(boolean animateIfChanged) {
        if (binding == null) {
            return;
        }
        cancelBalanceAnimators();

        if (balanceHidden) {
            MotionHelper.crossfadeText(binding.tvHomeBalance, "•••••••• VNĐ");
            MotionHelper.crossfadeText(binding.btnToggleBalance, "Hiện");
            binding.btnToggleBalance.setIconResource(R.drawable.ic_eye_open);
        } else {
            MotionHelper.crossfadeText(binding.btnToggleBalance, "Ẩn");
            binding.btnToggleBalance.setIconResource(R.drawable.ic_eye_off);
            if (
                animateIfChanged &&
                (!hasAnimatedInitialBalance || lastDisplayedBalance != latestAvailableBalance)
            ) {
                long fromValue = hasAnimatedInitialBalance ? lastDisplayedBalance : 0L;
                MotionHelper.animateVndCounter(
                    binding.tvHomeBalance,
                    fromValue,
                    latestAvailableBalance,
                    700L
                );
                hasAnimatedInitialBalance = true;
                lastDisplayedBalance = latestAvailableBalance;
            } else {
                MotionHelper.crossfadeText(
                    binding.tvHomeBalance,
                    CurrencyUtils.formatVnd(latestAvailableBalance)
                );
            }
        }
    }

    private class HistoryAdapter extends RecyclerView.Adapter<HistoryAdapter.RowHolder> {

        @NonNull
        @Override
        public RowHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            ItemHistoryRowBinding rowBinding = ItemHistoryRowBinding.inflate(
                LayoutInflater.from(parent.getContext()),
                parent,
                false
            );
            RowHolder holder = new RowHolder(rowBinding);
            MotionHelper.applyTactilePress(holder.itemView);
            return holder;
        }

        @Override
        public void onBindViewHolder(@NonNull RowHolder holder, int position) {
            resetItemTransforms(holder.itemView);

            CustomerModels.HistoryItem item = historyRows.get(position);
            holder.rowBinding.tvHistoryTitle.setText(
                item.content != null && !item.content.isEmpty()
                    ? item.content
                    : item.transactionType
            );
            holder.rowBinding.tvHistoryMeta.setText(
                item.traceId + " · " + (item.timestamp != null ? item.timestamp : "")
            );
            holder.rowBinding.tvHistoryAmount.setText(
                CurrencyUtils.formatSignedVnd(item.changeAmount)
            );

            boolean incoming = item.changeAmount >= 0;
            int amountColor = ContextCompat.getColor(
                requireContext(),
                incoming ? R.color.phl_emerald : R.color.phl_danger
            );
            holder.rowBinding.tvHistoryAmount.setTextColor(amountColor);
            holder.rowBinding.badgeHistoryDirection.setBackgroundResource(
                incoming ? R.drawable.bg_icon_circle_emerald : R.drawable.bg_icon_circle_danger
            );
            holder.rowBinding.ivHistoryDirection.setImageResource(
                incoming ? R.drawable.ic_txn_in : R.drawable.ic_txn_out
            );
            holder.rowBinding.ivHistoryDirection.setColorFilter(amountColor);
            holder.itemView.setOnClickListener(v -> ReceiptDialogHelper.showReceipt(
                requireContext(),
                item.traceId,
                item.transactionType,
                Math.abs(item.changeAmount),
                item.fee,
                item.toAccName != null && !item.toAccName.isEmpty() ? item.toAccName : item.accountNumber,
                item.content,
                item.timestamp
            ));

            if (
                animatedRowsCount < 8 &&
                MotionHelper.areAnimationsEnabled(holder.itemView.getContext())
            ) {
                long delayMs = animatedRowsCount * 45L;
                animatedRowsCount++;
                float offsetPx = 14f * holder.itemView.getResources().getDisplayMetrics().density;
                holder.itemView.setAlpha(0f);
                holder.itemView.setTranslationY(offsetPx);
                holder.itemView
                    .animate()
                    .alpha(1f)
                    .translationY(0f)
                    .setDuration(260L)
                    .setStartDelay(delayMs)
                    .start();
            }

            holder.itemView.setOnClickListener(v ->
                ReceiptDialogHelper.showReceipt(
                    requireContext(),
                    item.traceId,
                    item.transactionType,
                    item.amount,
                    item.fee,
                    item.toAccName,
                    item.content,
                    item.timestamp
                )
            );
        }

        @Override
        public void onViewRecycled(@NonNull RowHolder holder) {
            resetItemTransforms(holder.itemView);
            super.onViewRecycled(holder);
        }

        private void resetItemTransforms(@NonNull View view) {
            view.animate().cancel();
            view.setAlpha(1f);
            view.setTranslationY(0f);
            view.setScaleX(1f);
            view.setScaleY(1f);
        }

        @Override
        public int getItemCount() {
            return historyRows.size();
        }

        class RowHolder extends RecyclerView.ViewHolder {

            final ItemHistoryRowBinding rowBinding;

            RowHolder(ItemHistoryRowBinding rowBinding) {
                super(rowBinding.getRoot());
                this.rowBinding = rowBinding;
            }
        }
    }

    private void loadVirtualCards() {
        if (!isAdded() || binding == null) return;
        ApiClient.customerApi(requireContext()).getVirtualCards().enqueue(
            new Callback<ApiResponse<List<CustomerModels.VirtualCardItem>>>() {
                @Override
                public void onResponse(
                    @NonNull Call<ApiResponse<List<CustomerModels.VirtualCardItem>>> call,
                    @NonNull Response<ApiResponse<List<CustomerModels.VirtualCardItem>>> response
                ) {
                    if (!isAdded() || binding == null) return;
                    if (response.code() == 401) {
                        handleSessionExpired();
                        return;
                    }
                    if (!response.isSuccessful() || response.body() == null) {
                        renderVirtualCard();
                        return;
                    }
                    virtualCards.clear();
                    if (response.body().data != null) {
                        virtualCards.addAll(response.body().data);
                    }
                    if (selectedCardIndex >= virtualCards.size()) {
                        selectedCardIndex = 0;
                    }
                    renderVirtualCard();
                }

                @Override
                public void onFailure(
                    @NonNull Call<ApiResponse<List<CustomerModels.VirtualCardItem>>> call,
                    @NonNull Throwable t
                ) {
                    if (isAdded() && binding != null) {
                        renderVirtualCard();
                    }
                }
            }
        );
    }

    private void renderVirtualCard() {
        if (binding == null) return;
        int count = virtualCards.size();
        binding.tvVirtualCardCount.setText(count + " thẻ");
        if (count == 0) {
            binding.layoutVirtualCardEmpty.setVisibility(View.VISIBLE);
            binding.layoutVirtualCardActive.setVisibility(View.GONE);
            return;
        }
        binding.layoutVirtualCardEmpty.setVisibility(View.GONE);
        binding.layoutVirtualCardActive.setVisibility(View.VISIBLE);

        CustomerModels.VirtualCardItem card = virtualCards.get(
            Math.min(selectedCardIndex, count - 1)
        );
        boolean isActive = "ACTIVE".equalsIgnoreCase(card.status);
        String network = "MASTERCARD".equalsIgnoreCase(card.cardNetwork) ? "MASTERCARD" : "VISA";
        binding.tvVirtualCardNetwork.setText("PHL VIRTUAL · " + network);
        binding.tvVirtualCardStatus.setText(isActive ? "HOẠT ĐỘNG" : "ĐÃ KHÓA");
        binding.tvVirtualCardStatus.setTextColor(
            ContextCompat.getColor(
                requireContext(),
                isActive ? R.color.phl_emerald : R.color.phl_danger
            )
        );
        binding.tvVirtualCardNumber.setText(
            VirtualCardDetailHelper.formatMaskedCardNumber(card.cardNumber)
        );
        binding.tvVirtualCardHolder.setText(
            card.cardHolderName != null ? card.cardHolderName.toUpperCase(Locale.ROOT) : "PHL MEMBER"
        );
        binding.tvVirtualCardExpiry.setText(
            String.format(Locale.US, "%02d/%02d", card.expiryMonth, card.expiryYear % 100)
        );
        binding.tvVirtualCardCvc.setText("•••");
        String accTypeLabel = "SAVINGS".equalsIgnoreCase(card.accountType)
            ? "TK Tiết kiệm"
            : "TK Thanh toán";
        binding.tvVirtualCardLinkedAcc.setText(
            accTypeLabel + " " + card.accountNumber + " · " + CurrencyUtils.formatVnd(card.availableBalance)
        );
        binding.btnToggleCardSecrets.setText("Xem số/CVC");
        binding.btnLockVirtualCard.setText(isActive ? "Khóa thẻ" : "Mở khóa");
        binding.btnSwitchVirtualCard.setVisibility(count > 1 ? View.VISIBLE : View.GONE);
        binding.btnSwitchVirtualCard.setText("Đổi thẻ (" + (selectedCardIndex + 1) + "/" + count + ")");
    }

    private void openSelectedCardDetailWithPin() {
        if (virtualCards.isEmpty() || !isAdded()) return;
        CustomerModels.VirtualCardItem card = virtualCards.get(
            Math.min(selectedCardIndex, virtualCards.size() - 1)
        );
        VirtualCardDetailHelper.openWithPin(
            requireContext(),
            card,
            this::loadVirtualCards,
            () -> ((CustomerMainActivity) requireActivity()).openUtilities(
                CustomerUtilitiesFragment.Mode.ALL
            )
        );
    }

    private void openCreateVirtualCardDialog() {
        if (!isAdded() || getContext() == null) return;
        if (cardEligibleAccounts.isEmpty()) {
            Toast.makeText(
                requireContext(),
                "Cần có ít nhất 1 tài khoản Thanh toán hoặc Tiết kiệm đang hoạt động.",
                Toast.LENGTH_LONG
            ).show();
            return;
        }

        BottomSheetDialog sheet = new BottomSheetDialog(requireContext());
        DialogCreateVirtualCardBinding db = DialogCreateVirtualCardBinding.inflate(getLayoutInflater());
        sheet.setContentView(db.getRoot());

        final CustomerModels.BankAccountItem[] picked = new CustomerModels.BankAccountItem[] {
            cardEligibleAccounts.get(0)
        };
        Runnable updateAccountBtn = () -> {
            CustomerModels.BankAccountItem acc = picked[0];
            String typeLabel = "SAVINGS".equalsIgnoreCase(acc.accountType)
                ? "TK Tiết kiệm"
                : "TK Thanh toán";
            db.btnPickCardAccount.setText(
                typeLabel + " · " + acc.accountNumber + " (" + CurrencyUtils.formatVnd(acc.availableBalance) + ")"
            );
        };
        updateAccountBtn.run();

        SessionManager session = new SessionManager(requireContext());
        if (db.edtCardHolderName.getText() == null || db.edtCardHolderName.getText().toString().trim().isEmpty()) {
            db.edtCardHolderName.setText(session.getFullName().toUpperCase(Locale.ROOT));
        }

        db.btnPickCardAccount.setOnClickListener(v -> {
            String[] labels = new String[cardEligibleAccounts.size()];
            for (int i = 0; i < cardEligibleAccounts.size(); i++) {
                CustomerModels.BankAccountItem acc = cardEligibleAccounts.get(i);
                String typeLabel = "SAVINGS".equalsIgnoreCase(acc.accountType)
                    ? "TK Tiết kiệm"
                    : "TK Thanh toán";
                labels[i] = typeLabel + " · " + acc.accountNumber + " (" + CurrencyUtils.formatVnd(acc.availableBalance) + ")";
            }
            new MaterialAlertDialogBuilder(requireContext())
                .setTitle("Chọn tài khoản nguồn liên kết thẻ")
                .setItems(labels, (d, which) -> {
                    picked[0] = cardEligibleAccounts.get(which);
                    updateAccountBtn.run();
                })
                .show();
        });

        db.btnSubmitCreateCard.setOnClickListener(v -> {
            String holder = db.edtCardHolderName.getText() == null
                ? ""
                : db.edtCardHolderName.getText().toString().trim();
            if (holder.length() < 2) {
                Toast.makeText(requireContext(), "Nhập tên chủ thẻ hợp lệ", Toast.LENGTH_SHORT).show();
                return;
            }
            String network = db.chipCardMastercard.isChecked() ? "MASTERCARD" : "VISA";
            PinDialogHelper.requirePin(
                requireContext(),
                "Xác nhận phát hành thẻ phi vật lý " + network,
                pin -> {
                    if (!isAdded() || !sheet.isShowing()) return;
                    db.btnSubmitCreateCard.setEnabled(false);
                    Map<String, Object> body = new HashMap<>();
                    body.put("accountNumber", picked[0].accountNumber);
                    body.put("cardNetwork", network);
                    body.put("cardHolderName", holder);
                    ApiClient.customerApi(requireContext()).issueVirtualCard(body).enqueue(
                        new Callback<ApiResponse<CustomerModels.VirtualCardItem>>() {
                            @Override
                            public void onResponse(
                                @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                                @NonNull Response<ApiResponse<CustomerModels.VirtualCardItem>> response
                            ) {
                                if (!isAdded()) return;
                                db.btnSubmitCreateCard.setEnabled(true);
                                if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                                    sheet.dismiss();
                                    selectedCardIndex = 0;
                                    Toast.makeText(
                                        requireContext(),
                                        "Đã phát hành & thêm thẻ phi vật lý vào Trang chủ!",
                                        Toast.LENGTH_LONG
                                    ).show();
                                    loadVirtualCards();
                                } else {
                                    Toast.makeText(
                                        requireContext(),
                                        ApiErrors.message(response, "Không phát hành được thẻ"),
                                        Toast.LENGTH_LONG
                                    ).show();
                                }
                            }

                            @Override
                            public void onFailure(
                                @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                                @NonNull Throwable t
                            ) {
                                if (!isAdded()) return;
                                db.btnSubmitCreateCard.setEnabled(true);
                                Toast.makeText(
                                    requireContext(),
                                    "Lỗi kết nối khi phát hành thẻ",
                                    Toast.LENGTH_SHORT
                                ).show();
                            }
                        }
                    );
                }
            );
        });

        sheet.show();
    }

    private void toggleCardStatus() {
        if (virtualCards.isEmpty() || !isAdded()) return;
        CustomerModels.VirtualCardItem card = virtualCards.get(
            Math.min(selectedCardIndex, virtualCards.size() - 1)
        );
        boolean isActive = "ACTIVE".equalsIgnoreCase(card.status);
        String nextStatus = isActive ? "LOCKED" : "ACTIVE";
        String actionLabel = isActive ? "khóa thẻ" : "mở khóa thẻ";

        PinDialogHelper.requirePin(
            requireContext(),
            "Xác nhận " + actionLabel + " •••• " +
                (card.cardNumber != null && card.cardNumber.length() >= 4
                    ? card.cardNumber.substring(card.cardNumber.length() - 4)
                    : ""),
            pin -> {
                Map<String, String> body = new HashMap<>();
                body.put("status", nextStatus);
                ApiClient.customerApi(requireContext()).updateVirtualCardStatus(card.id, body).enqueue(
                    new Callback<ApiResponse<CustomerModels.VirtualCardItem>>() {
                        @Override
                        public void onResponse(
                            @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                            @NonNull Response<ApiResponse<CustomerModels.VirtualCardItem>> response
                        ) {
                            if (!isAdded()) return;
                            if (response.isSuccessful()) {
                                Toast.makeText(
                                    requireContext(),
                                    isActive ? "Đã khóa thẻ phi vật lý" : "Đã mở khóa thẻ phi vật lý",
                                    Toast.LENGTH_SHORT
                                ).show();
                                loadVirtualCards();
                            } else {
                                Toast.makeText(
                                    requireContext(),
                                    ApiErrors.message(response, "Không thể cập nhật trạng thái thẻ"),
                                    Toast.LENGTH_LONG
                                ).show();
                            }
                        }

                        @Override
                        public void onFailure(
                            @NonNull Call<ApiResponse<CustomerModels.VirtualCardItem>> call,
                            @NonNull Throwable t
                        ) {
                            if (isAdded()) {
                                Toast.makeText(requireContext(), "Lỗi kết nối máy chủ", Toast.LENGTH_SHORT).show();
                            }
                        }
                    }
                );
            }
        );
    }
}
