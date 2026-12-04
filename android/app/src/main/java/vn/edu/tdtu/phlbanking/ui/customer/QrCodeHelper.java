package vn.edu.tdtu.phlbanking.ui.customer;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.view.Gravity;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import java.util.EnumMap;
import java.util.Map;
import vn.edu.tdtu.phlbanking.data.model.CustomerModels;

public final class QrCodeHelper {

    private QrCodeHelper() {}

    public static class ParsedQr {
        public String bankCode = "PHL";
        public String accountNumber = "";
        public String ownerName = "";
        public long amount = 0L;
        public String content = "";
    }

    public static String buildAccountQrPayload(
        @NonNull String bankCode,
        @NonNull String accountNumber,
        @NonNull String accountType,
        @NonNull String ownerName
    ) {
        JsonObject obj = new JsonObject();
        obj.addProperty("bank", bankCode);
        obj.addProperty("accountNumber", accountNumber);
        obj.addProperty("accountType", accountType);
        obj.addProperty("ownerName", ownerName);
        return new Gson().toJson(obj);
    }

    @Nullable
    public static ParsedQr parseQrPayload(@Nullable String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;

        if (trimmed.startsWith("{")) {
            try {
                JsonObject obj = new Gson().fromJson(trimmed, JsonObject.class);
                if (obj != null && obj.has("accountNumber")) {
                    ParsedQr parsed = new ParsedQr();
                    parsed.accountNumber = obj.get("accountNumber").getAsString().trim();
                    if (obj.has("bank") && !obj.get("bank").isJsonNull()) {
                        parsed.bankCode = obj.get("bank").getAsString().trim();
                    }
                    if (obj.has("ownerName") && !obj.get("ownerName").isJsonNull()) {
                        parsed.ownerName = obj.get("ownerName").getAsString().trim();
                    }
                    if (obj.has("amount") && !obj.get("amount").isJsonNull()) {
                        parsed.amount = obj.get("amount").getAsLong();
                    }
                    if (obj.has("content") && !obj.get("content").isJsonNull()) {
                        parsed.content = obj.get("content").getAsString().trim();
                    }
                    return parsed.accountNumber.length() >= 6 ? parsed : null;
                }
            } catch (Exception ignored) {}
        }

        if (trimmed.toUpperCase().startsWith("PHL:")) {
            String[] parts = trimmed.split(":");
            if (parts.length >= 3 && "TRANSFER".equalsIgnoreCase(parts[1])) {
                ParsedQr parsed = new ParsedQr();
                parsed.accountNumber = parts[2].trim();
                if (parts.length >= 4) parsed.ownerName = parts[3].trim();
                return parsed.accountNumber.length() >= 6 ? parsed : null;
            }
            if (parts.length >= 2) {
                ParsedQr parsed = new ParsedQr();
                parsed.accountNumber = parts[1].trim();
                return parsed.accountNumber.length() >= 6 ? parsed : null;
            }
        }

        if (trimmed.matches("^[A-Za-z0-9]{6,24}$")) {
            ParsedQr parsed = new ParsedQr();
            parsed.accountNumber = trimmed;
            return parsed;
        }

        return null;
    }

    @Nullable
    public static Bitmap generateQrBitmap(@NonNull String payload, int sizePx) {
        try {
            Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
            hints.put(EncodeHintType.MARGIN, 1);
            hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
            BitMatrix matrix = new QRCodeWriter().encode(
                payload,
                BarcodeFormat.QR_CODE,
                sizePx,
                sizePx,
                hints
            );
            int width = matrix.getWidth();
            int height = matrix.getHeight();
            int[] pixels = new int[width * height];
            for (int y = 0; y < height; y++) {
                int offset = y * width;
                for (int x = 0; x < width; x++) {
                    pixels[offset + x] = matrix.get(x, y) ? Color.BLACK : Color.WHITE;
                }
            }
            Bitmap bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            bmp.setPixels(pixels, 0, width, 0, 0, width, height);
            return bmp;
        } catch (Exception e) {
            return null;
        }
    }

    public static void showAccountQrDialog(
        @NonNull Context context,
        @NonNull CustomerModels.BankAccountItem acc,
        @NonNull String ownerName
    ) {
        String accNo = acc.accountNumber == null ? "" : acc.accountNumber;
        String accType = acc.accountType == null ? "CHECKING" : acc.accountType;
        String typeLabel = "SAVINGS".equalsIgnoreCase(accType)
            ? "Tài khoản Tiết kiệm"
            : "Tài khoản Thanh toán";
        String payload = buildAccountQrPayload("PHL", accNo, accType, ownerName);

        int sizePx = Math.round(context.getResources().getDisplayMetrics().density * 220f);
        Bitmap qrBmp = generateQrBitmap(payload, sizePx);

        LinearLayout container = new LinearLayout(context);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = Math.round(context.getResources().getDisplayMetrics().density * 20f);
        container.setPadding(pad, pad, pad, pad / 2);

        TextView tvOwner = new TextView(context);
        tvOwner.setText(ownerName.toUpperCase());
        tvOwner.setTextSize(16f);
        tvOwner.setTextColor(Color.parseColor("#0F2342"));
        tvOwner.setGravity(Gravity.CENTER);
        container.addView(tvOwner);

        TextView tvAcc = new TextView(context);
        tvAcc.setText(typeLabel + " · " + accNo);
        tvAcc.setTextSize(14f);
        tvAcc.setTextColor(Color.parseColor("#475569"));
        tvAcc.setGravity(Gravity.CENTER);
        tvAcc.setPadding(0, 6, 0, 16);
        container.addView(tvAcc);

        ImageView img = new ImageView(context);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(sizePx, sizePx);
        img.setLayoutParams(lp);
        if (qrBmp != null) {
            img.setImageBitmap(qrBmp);
        }
        container.addView(img);

        TextView tvHint = new TextView(context);
        tvHint.setText("Quét mã QR này tại màn hình Chuyển tiền để nhận tiền vào tài khoản.");
        tvHint.setTextSize(12f);
        tvHint.setTextColor(Color.parseColor("#64748B"));
        tvHint.setGravity(Gravity.CENTER);
        tvHint.setPadding(0, 16, 0, 0);
        container.addView(tvHint);

        new MaterialAlertDialogBuilder(context)
            .setTitle("Mã QR định danh tài khoản")
            .setView(container)
            .setPositiveButton("Đóng", null)
            .setNeutralButton("Sao chép mã QR", (d, w) -> {
                ClipboardManager cm =
                    (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("PHL QR", payload));
                    Toast.makeText(context, "Đã sao chép dữ liệu mã QR tài khoản", Toast.LENGTH_SHORT).show();
                }
            })
            .setNegativeButton("Chia sẻ STK", (d, w) -> {
                Intent share = new Intent(Intent.ACTION_SEND);
                share.setType("text/plain");
                share.putExtra(
                    Intent.EXTRA_TEXT,
                    "PHL Bank - " + ownerName + "\n" + typeLabel + ": " + accNo + "\nQR: " + payload
                );
                context.startActivity(Intent.createChooser(share, "Chia sẻ thông tin tài khoản"));
            })
            .show();
    }
}
