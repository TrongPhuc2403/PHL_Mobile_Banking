package vn.edu.tdtu.phlbanking.ui.customer;

import android.app.DatePickerDialog;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import java.text.NumberFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.databinding.ActivityTransactionStatsBinding;
import vn.edu.tdtu.phlbanking.databinding.ItemStatTransactionBinding;
import vn.edu.tdtu.phlbanking.ui.common.ApiErrors;
import vn.edu.tdtu.phlbanking.ui.common.MotionHelper;

public class TransactionStatsActivity extends AppCompatActivity {

    private enum PeriodMode {
        DAY,
        MONTH,
        YEAR,
        ALL,
    }

    private ActivityTransactionStatsBinding binding;
    private final List<CustomerModels.HistoryItem> allHistory = new ArrayList<>();
    private final Calendar selectedCal = Calendar.getInstance();
    private PeriodMode periodMode = PeriodMode.MONTH;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityTransactionStatsBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        binding.btnStatsBack.setOnClickListener(v -> finish());
        binding.tabPeriodDay.setOnClickListener(v -> switchMode(PeriodMode.DAY));
        binding.tabPeriodMonth.setOnClickListener(v -> switchMode(PeriodMode.MONTH));
        binding.tabPeriodYear.setOnClickListener(v -> switchMode(PeriodMode.YEAR));
        binding.tabPeriodAll.setOnClickListener(v -> switchMode(PeriodMode.ALL));

        binding.btnPrevPeriod.setOnClickListener(v -> shiftPeriod(-1));
        binding.btnNextPeriod.setOnClickListener(v -> shiftPeriod(1));
        binding.tvSelectedPeriodLabel.setOnClickListener(v -> openDatePickerIfApplicable());

        updatePeriodTabs();
        loadAllHistory();
    }

    @Override
    protected void onResume() {
        super.onResume();
        loadAllHistory();
    }

    @Override
    public void finish() {
        super.finish();
        MotionHelper.applyActivityTransition(this);
    }

    private void switchMode(PeriodMode mode) {
        periodMode = mode;
        updatePeriodTabs();
        recomputeAndRender();
    }

    private void shiftPeriod(int delta) {
        if (periodMode == PeriodMode.DAY) {
            selectedCal.add(Calendar.DAY_OF_MONTH, delta);
        } else if (periodMode == PeriodMode.MONTH) {
            selectedCal.add(Calendar.MONTH, delta);
        } else if (periodMode == PeriodMode.YEAR) {
            selectedCal.add(Calendar.YEAR, delta);
        }
        updatePeriodTabs();
        recomputeAndRender();
    }

    private void openDatePickerIfApplicable() {
        if (periodMode == PeriodMode.ALL) return;
        new DatePickerDialog(
            this,
            (view, year, month, dayOfMonth) -> {
                selectedCal.set(Calendar.YEAR, year);
                selectedCal.set(Calendar.MONTH, month);
                selectedCal.set(Calendar.DAY_OF_MONTH, dayOfMonth);
                updatePeriodTabs();
                recomputeAndRender();
            },
            selectedCal.get(Calendar.YEAR),
            selectedCal.get(Calendar.MONTH),
            selectedCal.get(Calendar.DAY_OF_MONTH)
        )
            .show();
    }

    private void updatePeriodTabs() {
        styleTab(binding.tabPeriodDay, periodMode == PeriodMode.DAY);
        styleTab(binding.tabPeriodMonth, periodMode == PeriodMode.MONTH);
        styleTab(binding.tabPeriodYear, periodMode == PeriodMode.YEAR);
        styleTab(binding.tabPeriodAll, periodMode == PeriodMode.ALL);

        if (periodMode == PeriodMode.ALL) {
            binding.layoutDateNavigator.setVisibility(View.GONE);
        } else {
            binding.layoutDateNavigator.setVisibility(View.VISIBLE);
            int d = selectedCal.get(Calendar.DAY_OF_MONTH);
            int m = selectedCal.get(Calendar.MONTH) + 1;
            int y = selectedCal.get(Calendar.YEAR);
            if (periodMode == PeriodMode.DAY) {
                binding.tvSelectedPeriodLabel.setText(String.format(Locale.US, "Ngày %02d/%02d/%04d", d, m, y));
            } else if (periodMode == PeriodMode.MONTH) {
                binding.tvSelectedPeriodLabel.setText(String.format(Locale.US, "Tháng %02d/%04d", m, y));
            } else {
                binding.tvSelectedPeriodLabel.setText(String.format(Locale.US, "Năm %04d", y));
            }
        }
    }

    private void styleTab(TextView tab, boolean active) {
        if (active) {
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(ContextCompat.getColor(this, R.color.phl_navy));
            bg.setCornerRadius(dp(10));
            tab.setBackground(bg);
            tab.setTextColor(Color.WHITE);
        } else {
            tab.setBackground(null);
            tab.setTextColor(ContextCompat.getColor(this, R.color.phl_text_secondary));
        }
    }

    private void loadAllHistory() {
        ApiClient.customerApi(this)
            .getHistory(null, 200, 0)
            .enqueue(
                new Callback<CustomerModels.HistoryPage>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<CustomerModels.HistoryPage> call,
                        @NonNull Response<CustomerModels.HistoryPage> response
                    ) {
                        if (isFinishing() || isDestroyed()) return;
                        if (response.isSuccessful() && response.body() != null && response.body().data != null) {
                            allHistory.clear();
                            allHistory.addAll(response.body().data);
                            syncPeriodToLatestIfCurrentEmpty();
                            recomputeAndRender();
                        } else {
                            Toast.makeText(
                                TransactionStatsActivity.this,
                                ApiErrors.message(response, "Không tải được dữ liệu thống kê"),
                                Toast.LENGTH_SHORT
                            ).show();
                        }
                    }

                    @Override
                    public void onFailure(@NonNull Call<CustomerModels.HistoryPage> call, @NonNull Throwable t) {
                        if (isFinishing() || isDestroyed()) return;
                        Toast.makeText(
                            TransactionStatsActivity.this,
                            "Mất kết nối máy chủ khi tải thống kê",
                            Toast.LENGTH_SHORT
                        ).show();
                    }
                }
            );
    }

    private void recomputeAndRender() {
        List<CustomerModels.HistoryItem> filtered = new ArrayList<>();
        long totalIn = 0L;
        long totalOut = 0L;
        int countIn = 0;
        int countOut = 0;

        Map<String, Long> categoryTotals = new LinkedHashMap<>();
        categoryTotals.put("Chuyển khoản", 0L);
        categoryTotals.put("Hóa đơn & Tiện ích", 0L);
        categoryTotals.put("Nạp / Rút tiền", 0L);
        categoryTotals.put("Tiết kiệm & Vay", 0L);

        for (CustomerModels.HistoryItem item : allHistory) {
            if (!matchesSelectedPeriod(item.timestamp)) {
                continue;
            }
            filtered.add(item);

            long amt = Math.abs(item.changeAmount != 0L ? item.changeAmount : item.amount);
            boolean isCredit = "CREDIT".equalsIgnoreCase(item.direction);
            if (isCredit) {
                totalIn += amt;
                countIn++;
            } else {
                totalOut += amt;
                countOut++;
            }

            String cat = classifyCategory(item.transactionType);
            categoryTotals.put(cat, categoryTotals.getOrDefault(cat, 0L) + amt);
        }

        long net = totalIn - totalOut;
        String netPrefix = net > 0 ? "+" : (net < 0 ? "-" : "");
        binding.tvStatsNetAmount.setText(netPrefix + formatVnd(Math.abs(net)));
        binding.tvStatsNetAmount.setTextColor(
            net >= 0
                ? ContextCompat.getColor(this, R.color.phl_emerald_dark)
                : Color.parseColor("#DC2626")
        );

        binding.tvStatsTotalIn.setText("+" + formatVnd(totalIn));
        binding.tvStatsCountIn.setText(countIn + " giao dịch");
        binding.tvStatsTotalOut.setText("-" + formatVnd(totalOut));
        binding.tvStatsCountOut.setText(countOut + " giao dịch");
        binding.tvStatsCountBadge.setText(filtered.size() + " GD");

        long sumFlow = totalIn + totalOut;
        float inWeight = sumFlow > 0 ? Math.max(2f, (totalIn * 100f) / sumFlow) : 50f;
        float outWeight = sumFlow > 0 ? Math.max(2f, (totalOut * 100f) / sumFlow) : 50f;
        if (totalIn == 0L && totalOut > 0L) inWeight = 0f;
        if (totalOut == 0L && totalIn > 0L) outWeight = 0f;

        LinearLayout.LayoutParams inLp = (LinearLayout.LayoutParams) binding.viewInflowBar.getLayoutParams();
        inLp.weight = inWeight;
        binding.viewInflowBar.setLayoutParams(inLp);

        LinearLayout.LayoutParams outLp = (LinearLayout.LayoutParams) binding.viewOutflowBar.getLayoutParams();
        outLp.weight = outWeight;
        binding.viewOutflowBar.setLayoutParams(outLp);

        renderCategoryBreakdown(categoryTotals, sumFlow);
        renderTransactions(filtered);
    }

    private void renderCategoryBreakdown(Map<String, Long> totals, long grandTotal) {
        binding.containerCategoryBreakdown.removeAllViews();
        for (Map.Entry<String, Long> entry : totals.entrySet()) {
            long val = entry.getValue();
            int pct = grandTotal > 0 ? (int) Math.round((val * 100.0) / grandTotal) : 0;

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setPadding(0, dp(6), 0, dp(6));

            LinearLayout header = new LinearLayout(this);
            header.setOrientation(LinearLayout.HORIZONTAL);

            TextView tvName = new TextView(this);
            tvName.setText(entry.getKey());
            tvName.setTextSize(12.5f);
            tvName.setTextColor(ContextCompat.getColor(this, R.color.phl_navy));
            LinearLayout.LayoutParams nameLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            tvName.setLayoutParams(nameLp);

            TextView tvVal = new TextView(this);
            tvVal.setText(formatVnd(val) + " (" + pct + "%)");
            tvVal.setTextSize(12f);
            tvVal.setTextColor(ContextCompat.getColor(this, R.color.phl_text_secondary));

            header.addView(tvName);
            header.addView(tvVal);

            ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
            bar.setMax(100);
            bar.setProgress(pct);
            LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(6)
            );
            barLp.topMargin = dp(4);
            bar.setLayoutParams(barLp);

            row.addView(header);
            row.addView(bar);
            binding.containerCategoryBreakdown.addView(row);
        }
    }

    private void renderTransactions(List<CustomerModels.HistoryItem> items) {
        binding.containerStatsTransactions.removeAllViews();
        if (items.isEmpty()) {
            binding.tvStatsEmpty.setVisibility(View.VISIBLE);
            return;
        }
        binding.tvStatsEmpty.setVisibility(View.GONE);
        LayoutInflater inflater = LayoutInflater.from(this);

        for (CustomerModels.HistoryItem item : items) {
            ItemStatTransactionBinding row = ItemStatTransactionBinding.inflate(
                inflater,
                binding.containerStatsTransactions,
                false
            );
            boolean isCredit = "CREDIT".equalsIgnoreCase(item.direction);
            long amt = Math.abs(item.changeAmount != 0L ? item.changeAmount : item.amount);

            GradientDrawable badgeBg = new GradientDrawable();
            badgeBg.setShape(GradientDrawable.OVAL);
            badgeBg.setColor(isCredit ? Color.parseColor("#ECFDF5") : Color.parseColor("#FEF2F2"));
            row.tvStatTxBadge.setBackground(badgeBg);
            row.tvStatTxBadge.setText(isCredit ? "↙" : "↗");
            row.tvStatTxBadge.setTextColor(isCredit ? Color.parseColor("#059669") : Color.parseColor("#DC2626"));

            String title = (item.content != null && !item.content.trim().isEmpty())
                ? item.content.trim()
                : classifyCategory(item.transactionType);
            if (item.toAccName != null && !item.toAccName.trim().isEmpty() && !"null".equalsIgnoreCase(item.toAccName)) {
                title = title + " · " + item.toAccName.trim();
            }
            row.tvStatTxTitle.setText(title);
            row.tvStatTxMeta.setText(formatDisplayTime(item.timestamp) + " · TK " + (item.accountNumber != null ? item.accountNumber : "--"));

            row.tvStatTxAmount.setText((isCredit ? "+" : "-") + formatVnd(amt));
            row.tvStatTxAmount.setTextColor(isCredit ? Color.parseColor("#059669") : Color.parseColor("#DC2626"));

            row.getRoot().setOnClickListener(v ->
                ReceiptDialogHelper.showReceipt(
                    this,
                    item.traceId,
                    item.transactionType,
                    amt,
                    item.fee,
                    item.toAccName,
                    item.content,
                    item.timestamp
                )
            );

            binding.containerStatsTransactions.addView(row.getRoot());
        }
    }

    private void syncPeriodToLatestIfCurrentEmpty() {
        if (allHistory.isEmpty() || periodMode == PeriodMode.ALL) return;
        for (CustomerModels.HistoryItem item : allHistory) {
            if (matchesSelectedPeriod(item.timestamp)) {
                return;
            }
        }
        Calendar latest = parseTimestamp(allHistory.get(0).timestamp);
        if (latest != null) {
            selectedCal.setTime(latest.getTime());
            updatePeriodTabs();
        }
    }

    private boolean matchesSelectedPeriod(String rawTimestamp) {
        if (periodMode == PeriodMode.ALL) return true;
        Calendar itemCal = parseTimestamp(rawTimestamp);
        if (itemCal == null) return false;

        int y1 = itemCal.get(Calendar.YEAR);
        int y2 = selectedCal.get(Calendar.YEAR);
        if (y1 != y2) return false;
        if (periodMode == PeriodMode.YEAR) return true;

        int m1 = itemCal.get(Calendar.MONTH);
        int m2 = selectedCal.get(Calendar.MONTH);
        if (m1 != m2) return false;
        if (periodMode == PeriodMode.MONTH) return true;

        return itemCal.get(Calendar.DAY_OF_MONTH) == selectedCal.get(Calendar.DAY_OF_MONTH);
    }

    private Calendar parseTimestamp(String raw) {
        if (raw == null || raw.trim().isEmpty()) return null;
        String value = raw.trim();
        String[] patterns = new String[] {
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss",
            "yyyy-MM-dd HH:mm:ss",
            "yyyy-MM-dd",
        };
        for (String p : patterns) {
            try {
                SimpleDateFormat sdf = new SimpleDateFormat(p, Locale.US);
                if (p.endsWith("'Z'")) {
                    sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
                }
                Date d = sdf.parse(value);
                if (d != null) {
                    Calendar c = Calendar.getInstance();
                    c.setTime(d);
                    return c;
                }
            } catch (Exception ignored) {
                // Try next format.
            }
        }
        return null;
    }

    private String formatDisplayTime(String raw) {
        Calendar c = parseTimestamp(raw);
        if (c == null) return raw != null ? raw : "";
        return String.format(
            Locale.US,
            "%02d/%02d/%04d %02d:%02d",
            c.get(Calendar.DAY_OF_MONTH),
            c.get(Calendar.MONTH) + 1,
            c.get(Calendar.YEAR),
            c.get(Calendar.HOUR_OF_DAY),
            c.get(Calendar.MINUTE)
        );
    }

    private String classifyCategory(String txType) {
        if (txType == null) return "Chuyển khoản";
        String upper = txType.toUpperCase(Locale.US);
        if (upper.contains("BILL") || upper.contains("UTILITY") || upper.contains("TOPUP") || upper.contains("FLIGHT") || upper.contains("HOTEL") || upper.contains("MOVIE")) {
            return "Hóa đơn & Tiện ích";
        }
        if (upper.contains("DEPOSIT") || upper.contains("WITHDRAW")) {
            return "Nạp / Rút tiền";
        }
        if (upper.contains("SAVINGS") || upper.contains("MORTGAGE") || upper.contains("LOAN")) {
            return "Tiết kiệm & Vay";
        }
        return "Chuyển khoản";
    }

    private String formatVnd(long amount) {
        return NumberFormat.getInstance(new Locale("vi", "VN")).format(amount) + " VNĐ";
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
