package vn.edu.tdtu.phlbanking.ui.customer;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.widget.EditText;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.core.content.ContextCompat;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import vn.edu.tdtu.phlbanking.databinding.ActivityQrScanBinding;

public class QrScanActivity extends AppCompatActivity {

    public static final String EXTRA_ACCOUNT_NUMBER = "qr_account_number";
    public static final String EXTRA_BANK_CODE = "qr_bank_code";
    public static final String EXTRA_OWNER_NAME = "qr_owner_name";
    public static final String EXTRA_AMOUNT = "qr_amount";
    public static final String EXTRA_CONTENT = "qr_content";

    private ActivityQrScanBinding binding;
    private ExecutorService cameraExecutor;
    private final AtomicBoolean handled = new AtomicBoolean(false);
    private final QRCodeReader qrReader = new QRCodeReader();
    private final Map<DecodeHintType, Object> decodeHints = new EnumMap<>(DecodeHintType.class);
    private boolean useFrontCamera = true;

    private final ActivityResultLauncher<String> permissionLauncher = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(),
        granted -> {
            if (granted) {
                startCamera();
            } else {
                binding.tvQrStatus.setText("Chưa cấp quyền camera. Bạn có thể nhập/dán mã QR bên dưới.");
            }
        }
    );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityQrScanBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        decodeHints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        decodeHints.put(DecodeHintType.CHARACTER_SET, "UTF-8");

        binding.toolbarQrScan.setNavigationOnClickListener(v -> finish());
        binding.btnManualQrInput.setOnClickListener(v -> showManualInputDialog());
        binding.btnToggleCamera.setOnClickListener(v -> {
            useFrontCamera = !useFrontCamera;
            binding.btnToggleCamera.setText(useFrontCamera ? "Cam sau" : "Cam trước");
            startCamera();
        });

        cameraExecutor = Executors.newSingleThreadExecutor();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA);
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (cameraExecutor != null) {
            cameraExecutor.shutdown();
        }
    }

    private void startCamera() {
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
        future.addListener(
            () -> {
                try {
                    ProcessCameraProvider provider = future.get();
                    Preview preview = new Preview.Builder().build();
                    preview.setSurfaceProvider(binding.previewViewQr.getSurfaceProvider());

                    ImageAnalysis analysis = new ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build();
                    analysis.setAnalyzer(cameraExecutor, this::analyzeImage);

                    CameraSelector selector = useFrontCamera
                        ? CameraSelector.DEFAULT_FRONT_CAMERA
                        : CameraSelector.DEFAULT_BACK_CAMERA;

                    provider.unbindAll();
                    provider.bindToLifecycle(this, selector, preview, analysis);
                    binding.tvQrStatus.setText(
                        (useFrontCamera ? "Camera trước" : "Camera sau") +
                            " · Đưa mã QR tài khoản vào khung hình để quét tự động"
                    );
                } catch (Exception e) {
                    runOnUiThread(() ->
                        binding.tvQrStatus.setText("Không mở được camera. Hãy dùng nút Nhập / dán mã QR.")
                    );
                }
            },
            ContextCompat.getMainExecutor(this)
        );
    }

    private void analyzeImage(@NonNull ImageProxy image) {
        if (handled.get()) {
            image.close();
            return;
        }
        try {
            ImageProxy.PlaneProxy[] planes = image.getPlanes();
            if (planes.length == 0) return;
            ByteBuffer buffer = planes[0].getBuffer();
            byte[] data = new byte[buffer.remaining()];
            buffer.get(data);
            int width = image.getWidth();
            int height = image.getHeight();
            int rowStride = planes[0].getRowStride();

            PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                data,
                Math.max(width, rowStride),
                height,
                0,
                0,
                width,
                height,
                false
            );
            BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(source));
            Result result = qrReader.decode(bitmap, decodeHints);
            if (result != null && result.getText() != null) {
                QrCodeHelper.ParsedQr parsed = QrCodeHelper.parseQrPayload(result.getText());
                if (parsed != null && handled.compareAndSet(false, true)) {
                    runOnUiThread(() -> finishWithQr(parsed));
                }
            }
        } catch (Exception ignored) {
            // Frame did not contain a decodable QR code.
        } finally {
            qrReader.reset();
            image.close();
        }
    }

    private void showManualInputDialog() {
        EditText input = new EditText(this);
        input.setHint("Dán chuỗi QR hoặc nhập số tài khoản...");
        int pad = Math.round(getResources().getDisplayMetrics().density * 16f);
        input.setPadding(pad, pad, pad, pad);

        new MaterialAlertDialogBuilder(this)
            .setTitle("Nhập / dán dữ liệu QR")
            .setView(input)
            .setPositiveButton("Xác nhận", (d, w) -> {
                String raw = input.getText() == null ? "" : input.getText().toString().trim();
                QrCodeHelper.ParsedQr parsed = QrCodeHelper.parseQrPayload(raw);
                if (parsed == null) {
                    Toast.makeText(this, "Mã QR hoặc số tài khoản không hợp lệ", Toast.LENGTH_SHORT).show();
                    return;
                }
                if (handled.compareAndSet(false, true)) {
                    finishWithQr(parsed);
                }
            })
            .setNegativeButton("Hủy", null)
            .show();
    }

    private void finishWithQr(@NonNull QrCodeHelper.ParsedQr parsed) {
        Intent data = new Intent();
        data.putExtra(EXTRA_ACCOUNT_NUMBER, parsed.accountNumber);
        data.putExtra(EXTRA_BANK_CODE, parsed.bankCode);
        data.putExtra(EXTRA_OWNER_NAME, parsed.ownerName);
        data.putExtra(EXTRA_AMOUNT, parsed.amount);
        data.putExtra(EXTRA_CONTENT, parsed.content);
        setResult(RESULT_OK, data);
        finish();
    }
}
