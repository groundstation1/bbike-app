package de.qgarden.chaosbike;

import android.content.Intent;
import android.os.Bundle;

import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

import java.util.Locale;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WatchyPlugin.class);   // the route to Watchy Link
        registerPlugin(OpenPlugin.class);     // places from other apps
        OpenPlugin.atStart(getIntent());
        super.onCreate(savedInstanceState);
        // the page draws behind the status and gesture bars: tell it how tall they are, as CSS variables
        // (Capacitor's own injection of these can run before the page exists and then fails)
        WebView web = bridge.getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(web, (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float d = getResources().getDisplayMetrics().density;
            insetsJs = String.format(Locale.ROOT,
                "(function(){var s=document.documentElement&&document.documentElement.style;if(!s)return;" +
                "s.setProperty('--safe-area-inset-top','%.1fpx');s.setProperty('--safe-area-inset-bottom','%.1fpx');})()",
                b.top / d, b.bottom / d);
            v.post(() -> web.evaluateJavascript(insetsJs, null));
            return insets;
        });
    }

    /** the latest insets as a script; the page also runs it once it has loaded (OpenPlugin.insets) */
    static volatile String insetsJs = "";

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        PluginHandle h = bridge == null ? null : bridge.getPlugin("Open");
        if (h != null) ((OpenPlugin) h.getInstance()).opened(intent);
    }
}
