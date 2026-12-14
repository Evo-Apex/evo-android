package cn.evotracker.android;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.json.JSONObject;
import com.journeyapps.barcodescanner.ScanOptions;

public final class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final int RECORDS_REQUEST = 470;
    private static final int SCAN_REQUEST = 471;
    private static final int MAX_IMPORT_BYTES = 16 * 1024 * 1024;
    private WebView web;
    private FrameLayout content;
    private EvoAccount account;
    private PhoneLanSync phoneLanSync;
    private volatile boolean lanSyncRunning;
    private volatile boolean activityForeground;
    private volatile CountDownLatch pendingLanAck;
    private final AtomicReference<byte[]> importData = new AtomicReference<>();
    private volatile boolean importPageReady;
    private String pendingImportResult;
    private boolean lightChrome;
    private volatile float safeTopDp;
    private volatile float safeRightDp;
    private volatile float safeBottomDp;
    private volatile float safeLeftDp;
    private final ExecutorService requests = Executors.newFixedThreadPool(4);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        configureEdgeToEdge();
        account = new EvoAccount(this);
        phoneLanSync = new PhoneLanSync(this);
        web = new WebView(this);
        content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Host(), "PaiquanAndroid");
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            var bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            var ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            int imeBottom = Math.max(0, ime.bottom);
            if (view.getPaddingLeft() != 0 || view.getPaddingTop() != 0
                    || view.getPaddingRight() != 0 || view.getPaddingBottom() != imeBottom) {
                view.setPadding(0, 0, 0, imeBottom);
            }
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            float nextTop = bars.top / density;
            float nextRight = bars.right / density;
            float nextBottom = imeBottom > 0 ? 0f : (bars.bottom / density);
            float nextLeft = bars.left / density;
            boolean changed = Math.abs(nextTop - safeTopDp) > 0.01f
                    || Math.abs(nextRight - safeRightDp) > 0.01f
                    || Math.abs(nextBottom - safeBottomDp) > 0.01f
                    || Math.abs(nextLeft - safeLeftDp) > 0.01f;
            safeTopDp = nextTop;
            safeRightDp = nextRight;
            safeBottomDp = nextBottom;
            safeLeftDp = nextLeft;
            if (changed) applySafeArea();
            applyBarAppearance();
            return WindowInsetsCompat.CONSUMED;
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                importPageReady = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                importPageReady = "/index.html".equals(Uri.parse(url).getPath());
                if (importPageReady) applySafeArea();
                if (importPageReady && pendingImportResult != null) {
                    String status = pendingImportResult;
                    pendingImportResult = null;
                    importResult(status);
                }
                if (importPageReady && activityForeground) startLanSync();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !ASSET_HOST.equals(request.getUrl().getHost());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!ASSET_HOST.equals(request.getUrl().getHost())) return null;
                String path = request.getUrl().getPath();
                if ("/_evo/import".equals(path)) {
                    byte[] bytes = importData.getAndSet(null);
                    if (bytes == null) return response(404, "Not Found", "text/plain", "");
                    return new WebResourceResponse("text/csv", "UTF-8", 200, "OK",
                            Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(bytes));
                }
                if ("/_evo/maps".equals(path) || "/_evo/predator".equals(path)) {
                    try {
                        return response(200, "OK", "application/json",
                                PublicStats.fetch(path.substring("/_evo/".length())).toString());
                    } catch (IOException | org.json.JSONException offline) {
                        return response(503, "Unavailable", "application/json", "{}");
                    }
                }
                if (path == null || path.contains("..") || path.contains("\\")) {
                    return response(404, "Not Found", "text/plain", "");
                }
                try {
                    return new WebResourceResponse(mime(path), "UTF-8", getAssets().open(path.substring(1)));
                } catch (IOException absent) {
                    return response(404, "Not Found", "text/plain", "");
                }
            }
        });
        setContentView(content);
        ViewCompat.requestApplyInsets(content);
        var prefs = getPreferences(MODE_PRIVATE);
        boolean initialLight = prefs.contains("lightChrome")
                ? prefs.getBoolean("lightChrome", false)
                : !isSystemDarkMode();
        applyChrome(initialLight);
        web.loadUrl("https://" + ASSET_HOST + "/index.html");
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityForeground = true;
        startLanSync();
    }

    @Override
    protected void onPause() {
        activityForeground = false;
        super.onPause();
    }

    private synchronized void startLanSync() {
        if (lanSyncRunning) return;
        lanSyncRunning = true;
        requests.execute(() -> {
            boolean retry = false;
            try {
                while (activityForeground && !isDestroyed()) {
                    JSONObject state = phoneLanSync.state();
                    if (state == null) return;
                    retry = true;
                    if (!importPageReady) {
                        Thread.sleep(500);
                        continue;
                    }
                    JSONObject update = phoneLanSync.changes(state);
                    if (!update.optBoolean("empty")) {
                        CountDownLatch acknowledged = new CountDownLatch(1);
                        pendingLanAck = acknowledged;
                        if (importPageReady) {
                            String message = update.toString();
                            runOnUiThread(() -> web.evaluateJavascript(
                                    "window.onEvoLanSync?.(" + JSONObject.quote(state.optString("device"))
                                            + "," + JSONObject.quote(message) + ")", null));
                        }
                        if (!acknowledged.await(20, TimeUnit.SECONDS)) throw new IOException("sync_save");
                        pendingLanAck = null;
                    }
                }
            } catch (IOException | GeneralSecurityException | org.json.JSONException | InterruptedException error) {
                if (error instanceof IOException && "unpaired".equals(error.getMessage())) {
                    try { phoneLanSync.forget(); } catch (IOException ignored) { }
                }
                if (BuildConfig.DEBUG) android.util.Log.d("EvoPhoneSync", "LAN sync paused", error);
            } finally {
                lanSyncRunning = false;
                if (retry && activityForeground && !isDestroyed()) web.postDelayed(this::startLanSync, 3000);
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (web != null && importPageReady) {
            web.evaluateJavascript("window.onEvoSystemTheme&&window.onEvoSystemTheme()", null);
        }
    }

    @SuppressWarnings("deprecation") // Transparent system bar colors for Android 9-14 edge-to-edge.
    private void configureEdgeToEdge() {
        var window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        WindowManager.LayoutParams attrs = window.getAttributes();
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        } else {
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        window.setAttributes(attrs);
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (android.os.Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
    }

    private boolean isSystemDarkMode() {
        int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applyChrome(boolean light) {
        lightChrome = light;
        int color = Color.parseColor(light ? "#f2f5f9" : "#0b0f17");
        getWindow().getDecorView().setBackgroundColor(color);
        content.setBackgroundColor(color);
        web.setBackgroundColor(color);
        applyBarAppearance();
    }

    private void applyBarAppearance() {
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), content);
        controller.setAppearanceLightStatusBars(lightChrome);
        controller.setAppearanceLightNavigationBars(lightChrome);
    }

    private void applySafeArea() {
        if (web == null || !importPageReady || isDestroyed()) return;
        String script = String.format(Locale.US,
                "window.onEvoSafeArea?.(%.2f,%.2f,%.2f,%.2f)",
                safeTopDp, safeRightDp, safeBottomDp, safeLeftDp);
        web.evaluateJavascript(script, null);
    }

    @SuppressLint("GestureBackNavigation") // Android 13+ uses the callback registered above.
    @Override
    public void onBackPressed() {
        goBack();
    }

    private void goBack() {
        web.evaluateJavascript("typeof androidBack === 'function' && androidBack()", result -> {
            if (!"true".equals(result)) finish();
        });
    }

    @Override
    protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request == SCAN_REQUEST) {
            if (status == RESULT_OK && data != null) {
                receiveRecords(data.getStringExtra("SCAN_RESULT"));
            } else {
                importResult("cancel");
            }
            return;
        }
        if (request != RECORDS_REQUEST) return;
        if (status != RESULT_OK || data == null) {
            importResult("cancel");
            return;
        }
        Uri uri = data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            importResult("read_error");
            return;
        }
        requests.execute(() -> {
            byte[] bytes;
            try (var input = getContentResolver().openInputStream(uri)) {
                if (input == null) throw new IOException("Missing document");
                bytes = LanRecords.read(input, MAX_IMPORT_BYTES);
            } catch (IOException | SecurityException | IllegalArgumentException error) {
                importResult("too_large".equals(error.getMessage()) ? "too_large" : "read_error");
                return;
            }
            importData.set(bytes);
            importResult("ready");
        });
    }

    private void receiveRecords(String code) {
        if (code != null && code.startsWith("evo-sync:")) {
            importResult("pairing");
            requests.execute(() -> {
                try {
                    phoneLanSync.pair(code);
                    importResult("paired");
                    startLanSync();
                } catch (IllegalArgumentException invalid) {
                    importResult("invalid_code");
                } catch (IOException | GeneralSecurityException | org.json.JSONException error) {
                    importResult(error instanceof IOException && "expired".equals(error.getMessage())
                            ? "expired" : "network");
                }
            });
            return;
        }
        importResult("receiving");
        requests.execute(() -> {
            try {
                importData.set(LanRecords.fetch(code, MAX_IMPORT_BYTES));
                importResult("ready");
            } catch (IllegalArgumentException invalid) {
                importResult("invalid_code");
            } catch (IOException | GeneralSecurityException error) {
                String status = error.getMessage();
                importResult("expired".equals(status) || "too_large".equals(status) ? status : "network");
            }
        });
    }

    private void importResult(String status) {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            if (!importPageReady) {
                pendingImportResult = status;
                return;
            }
            web.evaluateJavascript("window.onEvoImport?.(" + JSONObject.quote(status) + ")", null);
        });
    }

    @Override
    protected void onDestroy() {
        requests.shutdownNow();
        web.removeJavascriptInterface("PaiquanAndroid");
        web.destroy();
        super.onDestroy();
    }

    private static WebResourceResponse response(int code, String status, String mime, String data) {
        return new WebResourceResponse(mime, "UTF-8", code, status, Collections.emptyMap(),
                new ByteArrayInputStream(data.getBytes(StandardCharsets.UTF_8)));
    }

    private static String mime(String path) {
        int suffix = path.lastIndexOf('.');
        return switch (suffix == -1 ? "" : path.substring(suffix + 1)) {
            case "js" -> "application/javascript";
            case "css" -> "text/css";
            case "html" -> "text/html";
            case "json" -> "application/json";
            case "png" -> "image/png";
            case "jpg", "jpeg" -> "image/jpeg";
            case "webp" -> "image/webp";
            case "svg" -> "image/svg+xml";
            case "woff2" -> "font/woff2";
            default -> "application/octet-stream";
        };
    }

    public final class Host {
        @JavascriptInterface
        public String getVersionName() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public boolean isSystemDark() {
            return isSystemDarkMode();
        }

        @JavascriptInterface
        public String getSafeAreaInsets() {
            return String.format(Locale.US, "%.2f,%.2f,%.2f,%.2f",
                    safeTopDp, safeRightDp, safeBottomDp, safeLeftDp);
        }

        @JavascriptInterface
        public void accountRequest(String id, String action, String input) {
            if (id == null || !id.matches("[0-9a-f-]{36}") || action == null || input == null) return;
            requests.execute(() -> {
                String result;
                try {
                    result = account.run(action, input).toString();
                } catch (IOException | GeneralSecurityException | org.json.JSONException failure) {
                    result = "{\"ok\":false,\"error\":\"unavailable\"}";
                }
                String message = result;
                runOnUiThread(() -> {
                    if (!isDestroyed()) web.evaluateJavascript("window.onEvoAccount?.(" + JSONObject.quote(id)
                            + "," + JSONObject.quote(message) + ")", null);
                });
            });
        }

        @JavascriptInterface
        public void lanSyncApplied(String device, String epoch, long cursor) {
            CountDownLatch acknowledged = pendingLanAck;
            if (acknowledged == null) return;
            requests.execute(() -> {
                try {
                    JSONObject state = phoneLanSync.state();
                    if (state != null && state.optString("device").equals(device)) {
                        phoneLanSync.save(state.put("epoch", epoch).put("cursor", cursor));
                    }
                } catch (IOException | GeneralSecurityException | org.json.JSONException error) {
                    if (BuildConfig.DEBUG) android.util.Log.d("EvoPhoneSync", "Could not save sync cursor", error);
                } finally {
                    acknowledged.countDown();
                }
            });
        }

        @JavascriptInterface
        public void setLightChrome(boolean light) {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (lightChrome != light) {
                    applyChrome(light);
                    getPreferences(MODE_PRIVATE).edit().putBoolean("lightChrome", light).apply();
                } else {
                    applyBarAppearance();
                }
            });
        }

        @JavascriptInterface
        public void chooseRecordFile() {
            runOnUiThread(() -> {
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                picker.setType("*/*");
                picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                    startActivityForResult(picker, RECORDS_REQUEST);
                } catch (ActivityNotFoundException unavailable) {
                    importResult("read_error");
                }
            });
        }

        @JavascriptInterface
        public void scanRecordCode(boolean english) {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                var options = new ScanOptions()
                        .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                        .setOrientationLocked(false)
                        .setBeepEnabled(false)
                        .setPrompt(english ? "Scan the QR code in Evo on your computer" : "扫描电脑版 Evo 的战绩传输二维码");
                try {
                    startActivityForResult(options.createScanIntent(MainActivity.this), SCAN_REQUEST);
                } catch (ActivityNotFoundException unavailable) {
                    importResult("camera_error");
                }
            });
        }

        @JavascriptInterface
        public void share(String title, String path) {
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, title);
                startActivity(Intent.createChooser(send, null));
            });
        }
    }
}
