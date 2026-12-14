package io.wanderwork.app;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // Matches the app background (index.css / capacitor.config.ts splash).
    private static final int APP_BACKGROUND = Color.parseColor("#F9FAFB");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        fitWebViewInsideSystemBars();
    }

    /**
     * Android 15+ draws every app edge to edge once it targets SDK 35+, and
     * Android 16 removes the opt-out. Capacitor 6 does not handle that, so the
     * page would slide under the status bar and the gesture bar. Draw edge to
     * edge on every Android version the same way, and push the WebView in by
     * the system bar and display cutout sizes. The bars themselves show the
     * app background with dark icons. The keyboard is left to the Capacitor
     * Keyboard plugin (resize: 'body' in capacitor.config.ts): also padding
     * for it here shrank the page twice.
     */
    private void fitWebViewInsideSystemBars() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        bars.setAppearanceLightStatusBars(true);
        bars.setAppearanceLightNavigationBars(true);

        View content = findViewById(android.R.id.content);
        content.setBackgroundColor(APP_BACKGROUND);
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;

        ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            ViewGroup.LayoutParams lp = webView.getLayoutParams();
            if (lp instanceof ViewGroup.MarginLayoutParams) {
                ViewGroup.MarginLayoutParams m = (ViewGroup.MarginLayoutParams) lp;
                m.setMargins(safe.left, safe.top, safe.right, safe.bottom);
                webView.setLayoutParams(m);
            }
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(content);
    }
}
