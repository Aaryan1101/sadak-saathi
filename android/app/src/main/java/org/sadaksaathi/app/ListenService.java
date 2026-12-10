package org.sadaksaathi.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Listening mode on Android: a foreground service (with the persistent "listening" notification
 * Android requires for the microphone) that keeps a speech recogniser running, hands each phrase
 * to {@link TriggerMatcher}, and on a hit posts a gentle reminder notification.
 *
 * Privacy: the recognised text is matched in memory and dropped. It is never logged, stored or
 * sent anywhere. Only the problem type, severity, time and last known location are remembered,
 * on this phone, for 24 hours.
 */
public class ListenService extends Service {
    static final String ACTION_START = "org.sadaksaathi.app.START";
    static final String ACTION_STOP = "org.sadaksaathi.app.STOP";
    static final String EXTRA_LANGUAGE = "language";
    static final String EXTRA_REMINDER = "reminder_id";

    private static final String CH_LISTENING = "listening";
    private static final String CH_REMINDERS = "reminders";
    private static final int ID_LISTENING = 1;
    private static final long COOLDOWN_MS = 15L * 60 * 1000;
    private static final long HOUR_MS = 60L * 60 * 1000;
    private static final int MAX_PER_HOUR = 3;
    private static final String PREFS = "sadak_listen";

    private static volatile ListenService instance;
    static volatile boolean running = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Long> lastByCategory = new HashMap<>();
    private final ArrayList<Long> recentHits = new ArrayList<>();
    private TriggerMatcher matcher;
    private SpeechRecognizer recognizer;
    private String language = "hi-IN";
    private int holds = 0;
    private long retryDelay = 400;

    /** The app's own microphone (the big mic button, Wispr Flow) takes priority: pause while it is in use. */
    static void hold(boolean on) {
        final ListenService service = instance;
        if (service == null) return;
        service.main.post(() -> service.setHold(on));
    }

    static boolean isRunning() { return running; }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            return START_NOT_STICKY;
        }
        if (intent.hasExtra(EXTRA_LANGUAGE)) language = intent.getStringExtra(EXTRA_LANGUAGE);
        createChannels();
        Notification notification = buildListeningNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(ID_LISTENING, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(ID_LISTENING, notification);
        }
        instance = this;
        running = true;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("enabled", true).putString("language", language).apply();
        if (matcher == null) {
            try (InputStream rules = getAssets().open("listen-rules.tsv")) {
                matcher = new TriggerMatcher(rules);
            } catch (IOException e) {
                shutdown();
                return START_NOT_STICKY;
            }
        }
        scheduleListen(200);
        // Not sticky: Android 14 refuses to restart a microphone service from the background.
        // Listening resumes the next time the app is opened.
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        instance = null;
        main.removeCallbacksAndMessages(null);
        destroyRecognizer();
        super.onDestroy();
    }

    private void shutdown() {
        running = false;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
        main.removeCallbacksAndMessages(null);
        destroyRecognizer();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    // ---- recognition loop -------------------------------------------------------------------

    private void setHold(boolean on) {
        holds = Math.max(0, holds + (on ? 1 : -1));
        if (holds > 0) {
            main.removeCallbacksAndMessages(null);
            destroyRecognizer();
        } else if (running) {
            scheduleListen(1200);
        }
    }

    private void scheduleListen(long delayMs) {
        main.removeCallbacksAndMessages(null);
        main.postDelayed(this::listen, delayMs);
    }

    private boolean hasPermission(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private void listen() {
        if (!running || holds > 0) return;
        if (!hasPermission(Manifest.permission.RECORD_AUDIO) || !SpeechRecognizer.isRecognitionAvailable(this)) {
            shutdown();
            return;
        }
        destroyRecognizer();
        recognizer = SpeechRecognizer.createSpeechRecognizer(this);
        recognizer.setRecognitionListener(listener);
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true); // on-device when the language pack is installed
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        try {
            recognizer.startListening(intent);
        } catch (RuntimeException e) {
            scheduleListen(2000);
        }
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (RuntimeException ignored) { /* already idle */ }
            try { recognizer.destroy(); } catch (RuntimeException ignored) { /* already gone */ }
            recognizer = null;
        }
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onPartialResults(Bundle partialResults) {}
        @Override public void onEvent(int eventType, Bundle params) {}

        @Override
        public void onResults(Bundle results) {
            retryDelay = 400;
            ArrayList<String> phrases = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (phrases != null && matcher != null) {
                for (String phrase : phrases) {
                    TriggerMatcher.Hit hit = matcher.match(phrase);
                    if (hit != null) { onHit(hit); break; }
                }
            }
            scheduleListen(300);
        }

        @Override
        public void onError(int error) {
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                    scheduleListen(300); // silence is normal
                    break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                    shutdown();
                    break;
                case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                    scheduleListen(2500);
                    break;
                default: // network, server, client, audio...
                    retryDelay = Math.min(retryDelay * 2, 30000);
                    scheduleListen(retryDelay);
            }
        }
    };

    // ---- a problem was heard ----------------------------------------------------------------

    private void onHit(TriggerMatcher.Hit hit) {
        long now = System.currentTimeMillis();
        recentHits.removeIf(stamp -> now - stamp >= HOUR_MS);
        if (recentHits.size() >= MAX_PER_HOUR) return;
        Long last = lastByCategory.get(hit.category);
        if (last != null && now - last < COOLDOWN_MS) return;
        lastByCategory.put(hit.category, now);
        recentHits.add(now);

        String id = "r" + Long.toString(now, 36);
        JSONObject reminder = new JSONObject();
        try {
            reminder.put("id", id);
            reminder.put("category", hit.category);
            reminder.put("severity", hit.severity);
            reminder.put("landmark", "");
            reminder.put("heardAt", ReminderStore.isoNow(now));
            reminder.put("heardAtMs", now);
            reminder.put("language", language);
            Location where = lastKnownLocation();
            if (where != null) {
                reminder.put("lat", Math.round(where.getLatitude() * 1e6) / 1e6);
                reminder.put("lng", Math.round(where.getLongitude() * 1e6) / 1e6);
                reminder.put("accuracy", Math.round(where.getAccuracy()));
            }
        } catch (JSONException e) {
            return;
        }
        ReminderStore.add(this, reminder);
        postReminderNotification(id, hit.category);
    }

    private Location lastKnownLocation() {
        if (!hasPermission(Manifest.permission.ACCESS_FINE_LOCATION) && !hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)) return null;
        LocationManager manager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        Location best = null;
        for (String provider : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER }) {
            try {
                Location candidate = manager.getLastKnownLocation(provider);
                if (candidate != null && (best == null || candidate.getTime() > best.getTime())) best = candidate;
            } catch (SecurityException | IllegalArgumentException ignored) {
                // provider unavailable or permission just revoked
            }
        }
        // A fix older than ten minutes would put the pin somewhere the person no longer is.
        return best != null && System.currentTimeMillis() - best.getTime() < 10L * 60 * 1000 ? best : null;
    }

    // ---- notifications ----------------------------------------------------------------------

    private void createChannels() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel listening = new NotificationChannel(CH_LISTENING, Labels.listeningTitle(language), NotificationManager.IMPORTANCE_LOW);
        listening.setShowBadge(false);
        manager.createNotificationChannel(listening);
        NotificationChannel reminders = new NotificationChannel(CH_REMINDERS, Labels.reminderTitle(language), NotificationManager.IMPORTANCE_DEFAULT);
        manager.createNotificationChannel(reminders);
    }

    private PendingIntent openApp(String reminderId) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (reminderId != null) open.putExtra(EXTRA_REMINDER, reminderId);
        return PendingIntent.getActivity(this, reminderId == null ? 0 : reminderId.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification buildListeningNotification() {
        Intent stop = new Intent(this, ListenService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CH_LISTENING)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle(Labels.listeningTitle(language))
                .setContentText(Labels.listeningText(language))
                .setOngoing(true)
                .setContentIntent(openApp(null))
                .addAction(new Notification.Action.Builder(null, Labels.stopLabel(language), stopIntent).build())
                .build();
    }

    private void postReminderNotification(String id, String category) {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) return;
        Notification notification = new Notification.Builder(this, CH_REMINDERS)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(Labels.reminderTitle(language))
                .setContentText(Labels.reminderText(language, category))
                .setStyle(new Notification.BigTextStyle().bigText(Labels.reminderText(language, category)))
                .setContentIntent(openApp(id))
                .setAutoCancel(true)
                .build();
        getSystemService(NotificationManager.class).notify(id.hashCode(), notification);
    }
}
