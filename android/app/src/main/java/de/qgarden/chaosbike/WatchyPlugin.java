package de.qgarden.chaosbike;

import android.content.ActivityNotFoundException;
import android.content.Intent;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Hands a planned route to Watchy Link (watchy.link), which rides it with the watch: the map on the watch,
 * following the phone's GPS. The route goes as JSON [[lon, lat], ...] in the intent.
 */
@CapacitorPlugin(name = "Watchy")
public class WatchyPlugin extends Plugin {
    @PluginMethod
    public void ride(PluginCall call) {
        String route = call.getString("route");
        if (route == null || route.isEmpty()) { call.reject("no route"); return; }
        Intent i = new Intent("watchy.link.RIDE")
            .setPackage("watchy.link")
            .putExtra("route", route)
            .putExtra("name", call.getString("name", ""));
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Watchy Link is not installed, or too old for rides");
        }
    }
}
