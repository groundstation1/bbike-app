package de.qgarden.chaosbike;

import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Places other apps open in Chaos Bike: geo: and google.navigation: links (Chaos Bike as the phone's map app),
 * and text shared to it (an address, a maps link). The page takes the one that started the app with take(),
 * later ones arrive as "open" events.
 */
@CapacitorPlugin(name = "Open")
public class OpenPlugin extends Plugin {
    private static JSObject pending;

    /** what an intent carries for the page, or null if it is not a place */
    static JSObject from(Intent i) {
        if (i == null) return null;
        JSObject o = new JSObject();
        String action = i.getAction();
        if (Intent.ACTION_VIEW.equals(action) && i.getData() != null) {
            Uri u = i.getData();
            String s = u.getScheme();
            if (!"geo".equals(s) && !"google.navigation".equals(s)) return null;
            o.put("uri", u.toString());
        } else if (Intent.ACTION_SEND.equals(action)) {
            String t = i.getStringExtra(Intent.EXTRA_TEXT);
            if (t == null || t.trim().isEmpty()) return null;
            String subject = i.getStringExtra(Intent.EXTRA_SUBJECT);
            o.put("text", (subject != null && !t.contains(subject) ? subject + " " : "") + t);
        } else return null;
        return o;
    }

    /** a new intent while running: straight to the page; at start: kept until the page asks */
    void opened(Intent i) {
        JSObject o = from(i);
        if (o != null) notifyListeners("open", o, true);
    }
    static void atStart(Intent i) { pending = from(i); }

    /** once the page is there: the bar heights it may have missed */
    @PluginMethod
    public void insets(PluginCall call) {
        String js = MainActivity.insetsJs;
        if (!js.isEmpty()) getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
        call.resolve();
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject o = pending;
        pending = null;
        call.resolve(o != null ? o : new JSObject());
    }
}
