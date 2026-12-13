package org.sadaksaathi.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The bridge between the web app and Android.
 *
 *  - start/stop/status: the always-on listening service (ListenService).
 *  - pending/clearPending: reminders heard while the app was closed.
 *  - hold/release: pause listening while the app uses the microphone itself.
 *  - listenOnce: speech recognition for the big mic button. Android's WebView has no Web Speech
 *    API, so the Android app uses the system recogniser (offline Hindi where the pack is installed).
 */
@CapacitorPlugin(
    name = "SadakListener",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, alias = "location"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class ListenerPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer oneShot;
    private PluginCall oneShotCall;
    private boolean oneShotHolding = false;
    private int oneShotTries = 0;

    // ---- permissions --------------------------------------------------------------------------

    private String[] wantedAliases() {
        return Build.VERSION.SDK_INT >= 33
                ? new String[] { "microphone", "location", "notifications" }
                : new String[] { "microphone", "location" };
    }

    private boolean micGranted() {
        return getPermissionState("microphone") == PermissionState.GRANTED;
    }

    // ---- always-on listening ------------------------------------------------------------------

    @PluginMethod
    public void start(PluginCall call) {
        if (micGranted()) { startService(call); return; }
        requestPermissionForAliases(wantedAliases(), call, "afterPermissions");
    }

    @PermissionCallback
    private void afterPermissions(PluginCall call) {
        if (!micGranted()) { call.reject("The microphone permission was not granted.", "denied"); return; }
        startService(call);
    }

    private void startService(PluginCall call) {
        Context context = getContext();
        Intent intent = new Intent(context, ListenService.class).setAction(ListenService.ACTION_START);
        intent.putExtra(ListenService.EXTRA_LANGUAGE, call.getString("language", "hi-IN"));
        try {
            context.startForegroundService(intent);
        } catch (RuntimeException e) {
            // Android only lets a microphone service start while the app is on screen.
            call.reject("Open the app and try again.", "background");
            return;
        }
        JSObject result = new JSObject();
        result.put("running", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        context.startService(new Intent(context, ListenService.class).setAction(ListenService.ACTION_STOP));
        JSObject result = new JSObject();
        result.put("running", false);
        call.resolve(result);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("running", ListenService.isRunning());
        result.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void hold(PluginCall call) {
        ListenService.hold(true);
        call.resolve();
    }

    @PluginMethod
    public void release(PluginCall call) {
        ListenService.hold(false);
        call.resolve();
    }

    // ---- reminders ----------------------------------------------------------------------------

    @PluginMethod
    public void pending(PluginCall call) {
        JSONArray list = ReminderStore.list(getContext());
        JSArray reminders = new JSArray();
        for (int i = 0; i < list.length(); i++) {
            JSONObject item = list.optJSONObject(i);
            if (item != null) reminders.put(item);
        }
        JSObject result = new JSObject();
        result.put("reminders", reminders);
        call.resolve(result);
    }

    @PluginMethod
    public void clearPending(PluginCall call) {
        String id = call.getString("id");
        if (id != null) ReminderStore.remove(getContext(), id);
        call.resolve();
    }

    // ---- one-shot speech for the mic button ---------------------------------------------------

    @PluginMethod
    public void listenOnce(PluginCall call) {
        if (!micGranted()) {
            requestPermissionForAliases(new String[] { "microphone" }, call, "afterListenPermission");
            return;
        }
        oneShotTries = 0;
        beginListening(call);
    }

    @PermissionCallback
    private void afterListenPermission(PluginCall call) {
        if (!micGranted()) { call.reject("denied", "denied"); return; }
        oneShotTries = 0;
        // Let the permission dialog finish closing before the recogniser opens the microphone.
        main.postDelayed(() -> beginListening(call), 500);
    }

    private void beginListening(PluginCall call) {
        main.post(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) { openSystemDialog(call, "unsupported"); return; }
            cancelOneShot();
            oneShotCall = call;
            if (!oneShotHolding) { ListenService.hold(true); oneShotHolding = true; }
            oneShot = SpeechRecognizer.createSpeechRecognizer(getContext());
            oneShot.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int eventType, Bundle params) {}

                /** The recogniser reports loudness in dB (about -2 quiet to 10 loud); the web page moves the mic with it. */
                @Override
                public void onRmsChanged(float rmsdB) {
                    JSObject event = new JSObject();
                    event.put("rms", rmsdB);
                    notifyListeners("level", event);
                }

                @Override
                public void onPartialResults(Bundle partial) {
                    ArrayList<String> text = partial == null ? null : partial.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (text != null && !text.isEmpty()) {
                        JSObject event = new JSObject();
                        event.put("text", text.get(0));
                        notifyListeners("partial", event);
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    ArrayList<String> text = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    JSObject result = new JSObject();
                    result.put("text", text == null || text.isEmpty() ? "" : text.get(0));
                    finishOneShot(result, null);
                }

                @Override
                public void onError(int error) {
                    switch (error) {
                        case SpeechRecognizer.ERROR_NO_MATCH:
                        case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: {
                            JSObject empty = new JSObject();
                            empty.put("text", "");
                            finishOneShot(empty, null);
                            break;
                        }
                        case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: finishOneShot(null, "denied"); break;
                        case SpeechRecognizer.ERROR_NETWORK:
                        case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                        case SpeechRecognizer.ERROR_SERVER: finishOneShot(null, "network"); break;
                        case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
                        case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: finishOneShot(null, "language-not-supported"); break;
                        case SpeechRecognizer.ERROR_CLIENT:
                        case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                        case SpeechRecognizer.ERROR_AUDIO: {
                            // Usually a leftover recogniser or a permission dialog that just closed: try again.
                            final PluginCall again = oneShotCall;
                            if (again != null && oneShotTries < 2) {
                                oneShotTries++;
                                cancelOneShot();
                                main.postDelayed(() -> { if (oneShotCall == again) beginListening(again); }, 450);
                            } else {
                                openSystemDialog(again, "error-" + error);
                            }
                            break;
                        }
                        default: openSystemDialog(oneShotCall, "error-" + error);
                    }
                }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", "hi-IN"));
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            try {
                oneShot.startListening(intent);
            } catch (RuntimeException e) {
                openSystemDialog(call, "error-start");
            }
        });
    }

    /** Last resort: Google's own voice dialog. Slower than the inline mic, but it works when the inline recogniser will not. */
    private void openSystemDialog(PluginCall call, String reason) {
        if (call == null) return;
        oneShotCall = null;
        cancelOneShot();
        // The crash countdown must never be covered by Google's dialog: it just reports the error and the page listens again.
        if (Boolean.TRUE.equals(call.getBoolean("noDialog", false))) { call.reject(reason, reason); return; }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", "hi-IN"));
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (intent.resolveActivity(getContext().getPackageManager()) == null) { call.reject(reason, reason); return; }
        try {
            startActivityForResult(call, intent, "systemDialogResult");
        } catch (RuntimeException e) {
            call.reject(reason, reason);
        }
    }

    @ActivityCallback
    private void systemDialogResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        String text = "";
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> list = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (list != null && !list.isEmpty()) text = list.get(0);
        }
        out.put("text", text);
        call.resolve(out);
    }

    private void finishOneShot(JSObject result, String errorCode) {
        PluginCall call = oneShotCall;
        oneShotCall = null;
        cancelOneShot();
        if (call == null) return;
        if (errorCode != null) call.reject(errorCode, errorCode);
        else call.resolve(result);
    }

    private void cancelOneShot() {
        if (oneShot != null) {
            try { oneShot.cancel(); } catch (RuntimeException ignored) { /* idle */ }
            try { oneShot.destroy(); } catch (RuntimeException ignored) { /* gone */ }
            oneShot = null;
        }
        if (oneShotHolding) { ListenService.hold(false); oneShotHolding = false; }
    }

    @PluginMethod
    public void cancelListen(PluginCall call) {
        main.post(() -> {
            PluginCall pending = oneShotCall;
            oneShotCall = null;
            cancelOneShot();
            if (pending != null) { JSObject empty = new JSObject(); empty.put("text", ""); pending.resolve(empty); }
        });
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        main.post(this::cancelOneShot);
        super.handleOnDestroy();
    }
}
