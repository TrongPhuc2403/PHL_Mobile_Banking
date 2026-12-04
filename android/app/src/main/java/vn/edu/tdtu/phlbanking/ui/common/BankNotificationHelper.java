package vn.edu.tdtu.phlbanking.ui.common;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import retrofit2.Call;
import retrofit2.Callback;
import retrofit2.Response;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.data.local.SessionManager;
import vn.edu.tdtu.phlbanking.data.model.ApiResponse;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;
import vn.edu.tdtu.phlbanking.data.remote.ApiClient;
import vn.edu.tdtu.phlbanking.ui.customer.CustomerMainActivity;

/**
 * Hiển thị thanh thông báo hệ thống (Android Notification Bar) cho biến động số dư
 * và các thao tác ngân hàng được ghi nhận trong bảng Notification của database.
 */
public final class BankNotificationHelper {

    public static final String CHANNEL_ID = "phl_bank_alerts";
    public static final String EXTRA_OPEN_NOTIFICATIONS = "extra_open_notifications";

    private static final String PREF_NAME = "phl_bank_notification_state";
    private static final String KEY_LAST_SEEN_PREFIX = "last_seen_id_";
    private static final int MAX_BURST_NOTIFICATIONS = 3;

    private BankNotificationHelper() {}

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Biến động số dư & Thông báo PHL Bank",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("Thông báo tức thời khi có giao dịch, biến động số dư và thao tác tài khoản");
        channel.enableVibration(true);
        channel.setShowBadge(true);
        manager.createNotificationChannel(channel);
    }

    public static boolean hasNotificationPermission(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return (
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        );
    }

    public static void syncAndShowNewNotifications(Context context) {
        Context appContext = context.getApplicationContext();
        SessionManager session = new SessionManager(appContext);
        String token = session.getAccessToken();
        if (token == null || token.isEmpty() || !hasNotificationPermission(appContext)) {
            return;
        }

        ensureChannel(appContext);

        ApiClient.customerApi(appContext)
            .getNotifications()
            .enqueue(
                new Callback<ApiResponse<CustomerModels.NotificationsResponse>>() {
                    @Override
                    public void onResponse(
                        @NonNull Call<ApiResponse<CustomerModels.NotificationsResponse>> call,
                        @NonNull Response<ApiResponse<CustomerModels.NotificationsResponse>> response
                    ) {
                        if (!response.isSuccessful() || response.body() == null || response.body().data == null) {
                            return;
                        }
                        List<CustomerModels.NotificationItem> items = response.body().data.notifications;
                        if (items == null || items.isEmpty()) {
                            return;
                        }
                        processNotificationItems(appContext, session.getUsername(), items);
                    }

                    @Override
                    public void onFailure(
                        @NonNull Call<ApiResponse<CustomerModels.NotificationsResponse>> call,
                        @NonNull Throwable t
                    ) {
                        // Bỏ qua khi mất mạng tạm thời; lần polling kế tiếp sẽ tự đồng bộ lại.
                    }
                }
            );
    }

    private static void processNotificationItems(
        Context appContext,
        String username,
        List<CustomerModels.NotificationItem> items
    ) {
        String userKey = KEY_LAST_SEEN_PREFIX + (username != null ? username : "default");
        SharedPreferences prefs = appContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
        long lastSeenId = prefs.getLong(userKey, 0L);

        long maxId = lastSeenId;
        for (CustomerModels.NotificationItem item : items) {
            if (item.id > maxId) {
                maxId = item.id;
            }
        }

        List<CustomerModels.NotificationItem> pending = new ArrayList<>();
        if (lastSeenId == 0L) {
            // Lần đầu đăng nhập: chỉ hiện thông báo chưa đọc mới nhất (nếu có), tránh báo dồn lịch sử cũ.
            for (CustomerModels.NotificationItem item : items) {
                if (!item.isRead) {
                    pending.add(item);
                    break;
                }
            }
        } else {
            for (CustomerModels.NotificationItem item : items) {
                if (item.id > lastSeenId) {
                    pending.add(item);
                }
            }
        }

        if (maxId > lastSeenId) {
            prefs.edit().putLong(userKey, maxId).apply();
        }

        if (pending.isEmpty()) {
            return;
        }

        // Hiển thị theo thứ tự cũ -> mới để thông báo mới nhất nằm trên cùng, giới hạn tối đa MAX_BURST_NOTIFICATIONS.
        if (pending.size() > MAX_BURST_NOTIFICATIONS) {
            pending = new ArrayList<>(pending.subList(0, MAX_BURST_NOTIFICATIONS));
        }
        Collections.reverse(pending);

        for (CustomerModels.NotificationItem item : pending) {
            showDatabaseNotification(appContext, item);
        }
    }

    public static void showDatabaseNotification(Context context, CustomerModels.NotificationItem item) {
        String title = item.title != null && !item.title.trim().isEmpty()
            ? item.title.trim()
            : "Thông báo từ PHL Bank";

        String body = buildFormattedBody(item);
        int notifId = (int) (item.id > 0 ? (item.id % Integer.MAX_VALUE) : System.currentTimeMillis());
        showBankNotification(context, notifId, title, body);
    }

    public static void showBankNotification(Context context, int notificationId, String title, String body) {
        Context appContext = context.getApplicationContext();
        if (!hasNotificationPermission(appContext)) {
            return;
        }
        ensureChannel(appContext);

        Intent intent = new Intent(appContext, CustomerMainActivity.class);
        intent.putExtra(EXTRA_OPEN_NOTIFICATIONS, true);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(appContext, notificationId, intent, flags);

        Bitmap tdtuLogo = BitmapFactory.decodeResource(appContext.getResources(), R.drawable.ic_tdtu_logo);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setLargeIcon(tdtuLogo)
            .setContentTitle("PHL Bank • " + title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(contentIntent);

        NotificationManagerCompat.from(appContext).notify(notificationId, builder.build());
    }

    private static String buildFormattedBody(CustomerModels.NotificationItem item) {
        if (item.message != null && !item.message.trim().isEmpty()) {
            return item.message.trim();
        }
        StringBuilder sb = new StringBuilder();
        if (item.accountNumber != null && !item.accountNumber.isEmpty()) {
            sb.append("TK ").append(item.accountNumber);
        }
        if (item.amount != null && item.amount > 0) {
            String sign = "CREDIT".equalsIgnoreCase(item.direction) ? "+" : "-";
            if (sb.length() > 0) sb.append(" | ");
            sb.append(sign).append(formatVnd(item.amount));
        }
        if (item.balanceAfter != null) {
            if (sb.length() > 0) sb.append(" | ");
            sb.append("Số dư: ").append(formatVnd(item.balanceAfter));
        }
        return sb.length() > 0 ? sb.toString() : "Giao dịch của bạn đã được ghi nhận.";
    }

    private static String formatVnd(long amount) {
        return NumberFormat.getInstance(new Locale("vi", "VN")).format(Math.abs(amount)) + " VNĐ";
    }
}
