package cn.evotracker.android;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

public final class StreamActivity extends Activity {
    private static final int MATCH = FrameLayout.LayoutParams.MATCH_PARENT;
    private static final int WRAP = FrameLayout.LayoutParams.WRAP_CONTENT;
    private StreamRoom room;
    private boolean english;
    private boolean light;
    private boolean failed;
    private int foreground;
    private int background;
    private int accent;
    private FrameLayout root;
    private LinearLayout page;
    private FrameLayout surface;
    private WebView web;
    private LinearLayout status;
    private TextView statusText;
    private Button retry;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private final Runnable loadingTimeout = () -> {
        if (web != null) {
            web.stopLoading();
            showError();
        }
    };

    @Override
    @SuppressWarnings("deprecation") // Android 15+ makes both bars edge to edge automatically.
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent intent = getIntent();
        room = StreamRoom.from(intent.getStringExtra("platform"), intent.getStringExtra("room"));
        if (room == null) {
            finish();
            return;
        }
        english = intent.getBooleanExtra("english", false);
        light = intent.getBooleanExtra("light", false);
        foreground = Color.parseColor(light ? "#17191e" : "#eceef2");
        background = Color.parseColor(light ? "#f1f4f9" : "#0d0f13");
        accent = Color.parseColor(light ? "#1d4f99" : "#8ec0ff");

        root = new FrameLayout(this);
        root.setBackgroundColor(background);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        }
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        root.addView(page, new FrameLayout.LayoutParams(MATCH, MATCH));
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            var bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            page.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        setContentView(root);
        WindowInsetsControllerCompat bars = new WindowInsetsControllerCompat(getWindow(), root);
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light);
        ViewCompat.requestApplyInsets(root);

        page.addView(toolbar(intent.getStringExtra("name")));
        surface = new FrameLayout(this);
        surface.setBackgroundColor(Color.BLACK);
        page.addView(surface, new LinearLayout.LayoutParams(MATCH, 0, 1));
        configurePlayer();
        surface.addView(web, new FrameLayout.LayoutParams(MATCH, MATCH));
        if (room.platform() == StreamRoom.Platform.bilibili) {
            surface.addOnLayoutChangeListener((view, left, top, right, bottom, ol, ot, or, ob) -> {
                int height = Math.min(bottom - top, (right - left) * 9 / 16);
                var layout = (FrameLayout.LayoutParams) web.getLayoutParams();
                if (height > 0 && layout.height != height) {
                    layout.height = height;
                    layout.gravity = Gravity.CENTER;
                    web.setLayoutParams(layout);
                }
            });
        }
        addStatus();
        load();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    private LinearLayout toolbar(String name) {
        var bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setMinimumHeight(dp(64));
        bar.setBackgroundColor(Color.parseColor(light ? "#eaf0f7" : "#0a0c10"));
        Button back = action("‹", this::goBack);
        back.setTextSize(30);
        back.setContentDescription(english ? "Back" : "返回");
        bar.addView(back, new LinearLayout.LayoutParams(dp(48), dp(56)));
        var labels = new LinearLayout(this);
        labels.setOrientation(LinearLayout.VERTICAL);
        String platform = english ? room.platform().en : room.platform().zh;
        TextView title = label(name == null || name.trim().isEmpty() ? platform : name, 17, foreground);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setSingleLine();
        title.setEllipsize(TextUtils.TruncateAt.END);
        labels.addView(title);
        labels.addView(label(platform, 13, accent));
        bar.addView(labels, new LinearLayout.LayoutParams(0, WRAP, 1));
        bar.addView(action(english ? "Open on platform" : "在平台打开", this::openExternal),
                new LinearLayout.LayoutParams(WRAP, dp(56)));
        return bar;
    }

    @SuppressLint("SetJavaScriptEnabled") // Playback runs in this WebView without the main app's JS bridge.
    private void configurePlayer() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        var options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMediaPlaybackRequiresUserGesture(true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                var url = request.getUrl();
                if (request.isForMainFrame()) {
                    if (room.allowsNavigation(url)) return false;
                    if (status.getVisibility() == View.VISIBLE && !failed) showError();
                    return true;
                }
                return !"https".equals(url.getScheme()) && !"about".equals(url.getScheme());
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                root.removeCallbacks(loadingTimeout);
                if (!failed) status.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame()) showError();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                leaveFullscreen();
                surface.removeView(view);
                view.destroy();
                web = null;
                Toast.makeText(StreamActivity.this,
                        english ? "The player closed. Open the room again." : "播放器已关闭，请重新打开直播间",
                        Toast.LENGTH_SHORT).show();
                finish();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreen != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreen = view;
                fullscreenCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.CENTER));
                var bars = new WindowInsetsControllerCompat(getWindow(), root);
                bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                bars.hide(WindowInsetsCompat.Type.systemBars());
            }

            @Override
            public void onHideCustomView() {
                leaveFullscreen();
            }
        });
    }

    private void addStatus() {
        status = new LinearLayout(this);
        status.setOrientation(LinearLayout.VERTICAL);
        status.setGravity(Gravity.CENTER);
        status.setPadding(dp(24), dp(16), dp(24), dp(16));
        status.setBackgroundColor(Color.BLACK);
        statusText = label("", 15, Color.WHITE);
        statusText.setGravity(Gravity.CENTER);
        ViewCompat.setAccessibilityLiveRegion(statusText, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.addView(statusText);
        retry = action(english ? "Retry" : "重试", this::load);
        retry.setTextColor(0xff8ec0ff);
        status.addView(retry, new LinearLayout.LayoutParams(WRAP, dp(48)));
        surface.addView(status, new FrameLayout.LayoutParams(MATCH, MATCH));
    }

    private void load() {
        root.removeCallbacks(loadingTimeout);
        web.stopLoading();
        failed = false;
        retry.setVisibility(View.GONE);
        statusText.setText(english ? "Loading stream…" : "正在加载直播间…");
        status.setVisibility(View.VISIBLE);
        root.postDelayed(loadingTimeout, 20_000);
        web.loadUrl(room.playerUri().toString());
    }

    private void showError() {
        root.removeCallbacks(loadingTimeout);
        failed = true;
        statusText.setText(english ? "Could not load the stream" : "直播间暂时无法加载");
        retry.setVisibility(View.VISIBLE);
        status.setVisibility(View.VISIBLE);
    }

    private void openExternal() {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, room.externalUri()));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, english ? "No app can open this stream" : "没有可打开此直播间的应用",
                    Toast.LENGTH_SHORT).show();
        }
    }

    private Button action(String text, Runnable run) {
        Button button = new Button(this, null, android.R.attr.borderlessButtonStyle);
        button.setText(text);
        button.setTextColor(accent);
        button.setTextSize(14);
        button.setAllCaps(false);
        button.setPadding(dp(8), 0, dp(8), 0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(light ? 0x20225caa : 0x308ec0ff),
                null, new ColorDrawable(Color.WHITE)));
        button.setOnClickListener(view -> run.run());
        return button;
    }

    private TextView label(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void leaveFullscreen() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        fullscreen = null;
        var callback = fullscreenCallback;
        fullscreenCallback = null;
        new WindowInsetsControllerCompat(getWindow(), root).show(WindowInsetsCompat.Type.systemBars());
        callback.onCustomViewHidden();
    }

    private void goBack() {
        if (fullscreen != null) leaveFullscreen();
        else finish();
    }

    @SuppressLint("GestureBackNavigation") // The Android 13+ callback is registered in onCreate.
    @Override
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onPause() {
        if (web != null) {
            web.evaluateJavascript("document.querySelectorAll('video,audio').forEach(media => media.pause())", null);
            web.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (root != null) root.removeCallbacks(loadingTimeout);
        leaveFullscreen();
        if (web != null) {
            surface.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
