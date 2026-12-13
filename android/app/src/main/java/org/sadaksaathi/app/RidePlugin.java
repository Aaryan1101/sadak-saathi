package org.sadaksaathi.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONException;

/**
 * Ride mode for the web app: configure (contacts, server, language), start/stop, SOS, a clearly
 * labelled test alert, cancel the countdown, "I'm safe". Events come back as plugin events:
 * rideState, countdown, countdownEnd, alert, alertFailed, alertClosed, bump, hazard.
 */
@CapacitorPlugin(
    name = "SadakRide",
    permissions = {
        @Permission(strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, alias = "location"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications"),
        @Permission(strings = { Manifest.permission.SEND_SMS }, alias = "sms")
    }
)
public class RidePlugin extends Plugin {

    @Override
    public void load() {
        DriveService.bridge = (event, data) -> {
            try {
                notifyListeners(event, JSObject.fromJSONObject(data));
            } catch (JSONException ignored) { /* an unreadable event is dropped */ }
        };
    }

    @Override
    protected void handleOnDestroy() {
        DriveService.bridge = null;
        super.handleOnDestroy();
    }

    private void send(String action) {
        Context context = getContext();
        Intent intent = new Intent(context, DriveService.class).setAction(action);
        context.startForegroundService(intent);
    }

    private boolean locationGranted() {
        return getPermissionState("location") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void configure(PluginCall call) {
        String server = call.getString("serverUrl", "");
        String device = call.getString("deviceId", "");
        if (!device.matches("[\\w-]{8,40}")) { call.reject("Invalid device id."); return; }
        if (!server.isEmpty() && !server.matches("https?://[^\\s]+")) { call.reject("Invalid server address."); return; }
        android.content.SharedPreferences.Editor editor = getContext().getSharedPreferences(DriveService.PREFS, Context.MODE_PRIVATE).edit();
        editor.putString("serverUrl", server);
        editor.putString("deviceId", device);
        editor.putString("name", call.getString("name", ""));
        editor.putBoolean("potholeDemo", Boolean.TRUE.equals(call.getBoolean("potholeDemo", false)));
        editor.putBoolean("lenientCrash", Boolean.TRUE.equals(call.getBoolean("lenientCrash", false)));
        editor.putString("language", call.getString("language", "hi-IN"));
        editor.putString("contacts", call.getArray("contacts") == null ? "[]" : call.getArray("contacts").toString());
        editor.apply();
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (locationGranted() && getPermissionState("sms") == PermissionState.GRANTED) { launch(call); return; }
        // SMS is asked for together with location: it lets the alert text your contacts by itself. Refusing it is allowed.
        String[] aliases = Build.VERSION.SDK_INT >= 33 ? new String[] { "location", "notifications", "sms" } : new String[] { "location", "sms" };
        requestPermissionForAliases(aliases, call, "afterPermissions");
    }

    @PermissionCallback
    private void afterPermissions(PluginCall call) {
        if (!locationGranted()) { call.reject("Location permission is needed to watch for a crash.", "denied"); return; }
        launch(call);
    }

    private void launch(PluginCall call) {
        try {
            send(DriveService.ACTION_START);
        } catch (RuntimeException e) {
            call.reject("Open the app and try again.", "background"); // Android only allows this while the app is on screen
            return;
        }
        JSObject result = new JSObject();
        result.put("running", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        send(DriveService.ACTION_STOP);
        JSObject result = new JSObject();
        result.put("running", false);
        call.resolve(result);
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(DriveService.snapshot()));
        } catch (JSONException e) {
            call.reject("status unavailable");
        }
    }

    private void withService(PluginCall call, String action) {
        if (!locationGranted()) { call.reject("Location permission is needed.", "denied"); return; }
        try {
            send(action);
        } catch (RuntimeException e) {
            call.reject("Open the app and try again.", "background");
            return;
        }
        call.resolve();
    }

    @PluginMethod public void sos(PluginCall call) { withService(call, DriveService.ACTION_SOS); }
    @PluginMethod public void simulateCrash(PluginCall call) { withService(call, DriveService.ACTION_TEST); }
    @PluginMethod public void cancelCountdown(PluginCall call) { withService(call, DriveService.ACTION_CANCEL); }
    @PluginMethod public void markSafe(PluginCall call) { withService(call, DriveService.ACTION_SAFE); }
}
