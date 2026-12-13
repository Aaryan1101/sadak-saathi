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
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import android.telephony.SmsManager;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Ride mode. While it is on, this foreground service (with its permanent notification) watches the
 * phone's motion and GPS for three things:
 *
 *  1. A CRASH (see {@link CrashDetector}). A loud, cancellable countdown starts; if nobody says
 *     "I'm OK", the server is asked to alert the emergency contacts with a live-location link.
 *  2. ROUGH ROAD ({@link BumpDetector}). Anonymous bump reports (place + strength, no identity) go to
 *     the server; when several phones agree it becomes a warning for other drivers.
 *  3. HAZARDS AHEAD ({@link HazardWarner}). Known road problems on the way are spoken once, in Hindi.
 *
 * Android-side limits: it can only be started while the app is on screen (Android 14), it stops if the
 * system kills it, and it never places a phone call by itself.
 */
public class DriveService extends Service implements SensorEventListener, LocationListener {
    static final String ACTION_START = "org.sadaksaathi.app.RIDE_START";
    static final String ACTION_STOP = "org.sadaksaathi.app.RIDE_STOP";
    static final String ACTION_SOS = "org.sadaksaathi.app.RIDE_SOS";
    static final String ACTION_TEST = "org.sadaksaathi.app.RIDE_TEST";
    static final String ACTION_CANCEL = "org.sadaksaathi.app.RIDE_CANCEL";
    static final String ACTION_SAFE = "org.sadaksaathi.app.RIDE_SAFE";
    static final String PREFS = "sadak_ride";

    /** The web app, when it is open, hears about everything through this. */
    interface Bridge { void emit(String event, JSONObject data); }

    static volatile Bridge bridge;
    static volatile boolean running = false;
    private static volatile DriveService instance;

    private static final String CH_RIDE = "ride";
    private static final String CH_SOS = "sos";
    private static final int ID_RIDE = 11;
    private static final int ID_SOS = 12;
    private static final double GRAVITY = 9.80665;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final CrashDetector crash = new CrashDetector();
    private final BumpDetector bumps = new BumpDetector();
    private final HazardWarner warner = new HazardWarner();
    private final PotholeDetector potholes = new PotholeDetector();
    private final java.util.ArrayDeque<double[]> fixTrail = new java.util.ArrayDeque<>(); // {t, lat, lng}
    private Sensor gravitySensor;
    private final double[] gravity = new double[3];
    private boolean haveGravity = false;
    private final List<JSONObject> bumpQueue = new ArrayList<>();
    private final Runnable tickTask = this::tickCountdown;

    private SensorManager sensors;
    private LocationManager locations;
    private Sensor accelerometer;
    private Sensor gyroscope;
    private boolean linearSensor;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private AudioTrack alarm;

    private Location lastFix;
    private long lastFixAt = Long.MIN_VALUE;
    private long lastHazardCheck = 0;

    private String countdownKind = null;
    private int secondsLeft = 0;
    private double crashImpactG = 0;
    private double crashSpeedKmh = 0;

    private String alertId;
    private String ownerToken;
    private String viewToken;
    private String alertKind;
    private long alertStartedAt;

    // ---- public control (called by the plugin on the main thread) --------------------------------

    static boolean isRunning() { return running; }

    static JSONObject snapshot() {
        JSONObject out = new JSONObject();
        try {
            DriveService service = instance;
            out.put("running", running);
            if (service != null) {
                out.put("countdown", service.countdownKind != null);
                out.put("alertId", service.alertId == null ? JSONObject.NULL : service.alertId);
            }
        } catch (JSONException ignored) { /* cannot happen with these keys */ }
        return out;
    }

    // ---- lifecycle ---------------------------------------------------------------------------

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_STOP : intent.getAction();
        if (ACTION_STOP.equals(action)) { shutdown(); return START_NOT_STICKY; }
        if (!running) {
            if (!begin()) { stopSelf(); return START_NOT_STICKY; }
        }
        if (ACTION_SOS.equals(action)) startCountdown("sos");
        else if (ACTION_TEST.equals(action)) startCountdown("test");
        else if (ACTION_CANCEL.equals(action)) cancelCountdown();
        else if (ACTION_SAFE.equals(action)) markSafe();
        return START_NOT_STICKY; // Android 14 will not restart a location service from the background
    }

    private boolean begin() {
        createChannels();
        Notification notification = rideNotification();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID_RIDE, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(ID_RIDE, notification);
        if (!hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)) return false;

        instance = this;
        running = true;
        sensors = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        accelerometer = sensors.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        linearSensor = accelerometer != null;
        if (!linearSensor) accelerometer = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accelerometer == null) { shutdown(); return false; }
        sensors.registerListener(this, accelerometer, SensorManager.SENSOR_DELAY_GAME);
        gravitySensor = sensors.getDefaultSensor(Sensor.TYPE_GRAVITY); // tells pothole sensing which way is down
        if (gravitySensor != null) sensors.registerListener(this, gravitySensor, SensorManager.SENSOR_DELAY_GAME);
        gyroscope = sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE); // optional: adds rotation evidence
        if (gyroscope != null) sensors.registerListener(this, gyroscope, SensorManager.SENSOR_DELAY_GAME);

        locations = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        try {
            locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
        } catch (SecurityException | IllegalArgumentException e) {
            shutdown();
            return false;
        }
        tts = new TextToSpeech(this, status -> {
            if (status != TextToSpeech.SUCCESS || tts == null) return;
            int result = tts.setLanguage(new Locale("hi", "IN"));
            if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(new Locale("en", "IN"));
            ttsReady = true;
        });
        restoreAlert();
        emit("rideState", json("running", true));
        main.postDelayed(this::flushBumps, 15000);
        return true;
    }

    private void shutdown() {
        running = false;
        instance = null;
        main.removeCallbacksAndMessages(null);
        stopAlarm();
        if (sensors != null) sensors.unregisterListener(this);
        if (locations != null) {
            try { locations.removeUpdates(this); } catch (SecurityException ignored) { /* permission just withdrawn */ }
        }
        if (tts != null) { tts.shutdown(); tts = null; ttsReady = false; }
        emit("rideState", json("running", false));
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        instance = null;
        network.shutdownNow();
        super.onDestroy();
    }

    // ---- sensing -----------------------------------------------------------------------------

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() == Sensor.TYPE_GYROSCOPE) {
            double rate = Math.sqrt(event.values[0] * event.values[0] + event.values[1] * event.values[1]
                    + event.values[2] * event.values[2]) * 180.0 / Math.PI; // rad/s to deg/s
            long now = SystemClock.elapsedRealtime();
            crash.onGyro(now, rate);
            potholes.onGyro(now, rate);
            return;
        }
        if (event.sensor.getType() == Sensor.TYPE_GRAVITY) {
            gravity[0] = event.values[0]; gravity[1] = event.values[1]; gravity[2] = event.values[2];
            haveGravity = true;
            return;
        }
        double x = event.values[0];
        double y = event.values[1];
        double z = event.values[2];
        double magnitude = Math.sqrt(x * x + y * y + z * z) / GRAVITY;
        double g = linearSensor ? magnitude : Math.abs(magnitude - 1.0); // plain accelerometer still carries gravity
        long t = SystemClock.elapsedRealtime();

        crash.setLenient(prefs().getBoolean("lenientCrash", false));
        CrashDetector.Event hit = crash.onAccel(t, g);
        if (hit != null) onCrash(hit);
        BumpDetector.Bump bump = bumps.onAccel(t, g);
        if (bump != null) onBump(bump);

        // Signed vertical acceleration (up = positive) for pothole sensing.
        if (!linearSensor) {
            // Plain accelerometer: estimate gravity with a slow low-pass when the gravity sensor is missing.
            if (!haveGravity) { gravity[0] = x; gravity[1] = y; gravity[2] = z; haveGravity = true; }
            if (gravitySensor == null) { gravity[0] += 0.02 * (x - gravity[0]); gravity[1] += 0.02 * (y - gravity[1]); gravity[2] += 0.02 * (z - gravity[2]); }
        }
        if (haveGravity) {
            double norm = Math.sqrt(gravity[0] * gravity[0] + gravity[1] * gravity[1] + gravity[2] * gravity[2]);
            if (norm > 1) {
                double lx = linearSensor ? x : x - gravity[0];
                double ly = linearSensor ? y : y - gravity[1];
                double lz = linearSensor ? z : z - gravity[2];
                double vertical = (lx * gravity[0] + ly * gravity[1] + lz * gravity[2]) / norm / GRAVITY;
                PotholeDetector.Pothole hole = potholes.onVertical(t, vertical);
                if (hole != null) onPothole(hole);
            }
        }
    }

    @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    public void onLocationChanged(Location location) {
        lastFix = location;
        lastFixAt = SystemClock.elapsedRealtime();
        double speed = location.hasSpeed() ? location.getSpeed() : 0;
        CrashDetector.Event hit = crash.onLocation(lastFixAt, speed);
        if (hit != null) onCrash(hit);
        bumps.onLocation(lastFixAt, speed);
        potholes.onLocation(lastFixAt, speed);
        fixTrail.addLast(new double[] { lastFixAt, location.getLatitude(), location.getLongitude() });
        while (fixTrail.size() > 12) fixTrail.removeFirst();
        if (lastFixAt - lastHazardCheck > 15000 && speed >= HazardWarner.MIN_SPEED_MPS) {
            lastHazardCheck = lastFixAt;
            checkHazards(location);
        }
    }

    @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
    @Override public void onProviderEnabled(String provider) {}
    @Override public void onProviderDisabled(String provider) {}

    private void onCrash(CrashDetector.Event hit) {
        crashImpactG = hit.impactG;
        crashSpeedKmh = hit.preSpeedKmh;
        final String kind = hit.confirmFirst ? "check" : "crash";
        main.post(() -> startCountdown(kind));
    }

    private void onBump(BumpDetector.Bump bump) {
        if (lastFix == null || SystemClock.elapsedRealtime() - lastFixAt > 5000) return;
        try {
            JSONObject item = new JSONObject();
            item.put("lat", lastFix.getLatitude());
            item.put("lng", lastFix.getLongitude());
            item.put("speedKmh", Math.round(bump.speedKmh));
            item.put("strength", bump.strength);
            synchronized (bumpQueue) { if (bumpQueue.size() < 20) bumpQueue.add(item); }
            emit("bump", json("strength", bump.strength));
        } catch (JSONException ignored) { /* skip this one */ }
    }

    /** A pothole is reported where the vehicle was when it hit, not where it is three seconds later. */
    private void onPothole(PotholeDetector.Pothole hole) {
        double[] best = null;
        for (double[] fix : fixTrail) if (best == null || Math.abs(fix[0] - hole.timeMs) < Math.abs(best[0] - hole.timeMs)) best = fix;
        if (best == null || Math.abs(best[0] - hole.timeMs) > 2500) return;
        try {
            JSONObject item = new JSONObject();
            item.put("lat", best[1]);
            item.put("lng", best[2]);
            item.put("speedKmh", Math.round(hole.speedKmh));
            item.put("pothole", true);
            item.put("dipG", Math.round(hole.dipG * 100) / 100.0);
            item.put("reboundG", Math.round(hole.reboundG * 100) / 100.0);
            if (prefs().getBoolean("potholeDemo", false)) item.put("demo", true);
            synchronized (bumpQueue) { if (bumpQueue.size() < 20) bumpQueue.add(item); }
            emit("pothole", json("reboundG", hole.reboundG));
        } catch (JSONException ignored) { /* skip this one */ }
    }

    private void flushBumps() {
        if (!running) return;
        final List<JSONObject> batch;
        synchronized (bumpQueue) { batch = new ArrayList<>(bumpQueue); bumpQueue.clear(); }
        final String server = server();
        final String device = prefs().getString("deviceId", "");
        java.util.Collections.sort(batch, (a, b) -> Boolean.compare(b.optBoolean("pothole"), a.optBoolean("pothole"))); // potholes first: only five go out per round
        if (!batch.isEmpty() && server != null && !device.isEmpty()) {
            network.execute(() -> {
                for (JSONObject item : batch.subList(0, Math.min(batch.size(), 5))) {
                    try {
                        item.put("deviceId", device);
                        Http.request("POST", server + "/api/road-events", item.toString());
                    } catch (Exception ignored) { /* offline: these readings are simply dropped */ }
                }
            });
        }
        main.postDelayed(this::flushBumps, 15000);
    }

    private void checkHazards(Location here) {
        final String server = server();
        if (server == null) return;
        final double lat = here.getLatitude();
        final double lng = here.getLongitude();
        final double bearing = here.hasBearing() ? here.getBearing() : -1;
        final double speed = here.getSpeed();
        network.execute(() -> {
            try {
                Http.Result result = Http.request("GET", server + "/api/hazards?lat=" + lat + "&lng=" + lng + "&radius=400", null);
                if (!result.ok()) return;
                JSONArray array = new JSONObject(result.body).getJSONArray("hazards");
                List<HazardWarner.Hazard> hazards = new ArrayList<>();
                for (int i = 0; i < array.length(); i++) {
                    JSONObject h = array.getJSONObject(i);
                    hazards.add(new HazardWarner.Hazard(h.getString("key"), h.getString("category"), h.optString("severity", "Normal"), h.getDouble("lat"), h.getDouble("lng")));
                }
                final HazardWarner.Warning warning = warner.next(lat, lng, bearing, speed, System.currentTimeMillis(), hazards);
                if (warning != null) main.post(() -> speakHazard(warning));
            } catch (Exception ignored) { /* offline or odd reply: no warning this time */ }
        });
    }

    private void speakHazard(HazardWarner.Warning warning) {
        if (countdownKind != null) return; // an alert has priority over road chatter
        String language = prefs().getString("language", "hi-IN");
        String text = Labels.hazardWarning(language, warning.hazard.category, warning.metres);
        if (ttsReady && tts != null) tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "hazard");
        try {
            JSONObject data = new JSONObject();
            data.put("category", warning.hazard.category);
            data.put("metres", warning.metres);
            emit("hazard", data);
        } catch (JSONException ignored) { /* skip event */ }
    }

    // ---- crash / SOS countdown -----------------------------------------------------------------

    private void startCountdown(String kind) {
        if (countdownKind != null) return;
        if (alertId != null && !"test".equals(kind)) return; // an alert is already out
        countdownKind = kind;
        secondsLeft = "sos".equals(kind) ? 5 : "test".equals(kind) ? 12 : "check".equals(kind) ? 20 : 30;
        if ("check".equals(kind)) {
            // Quiet start: only the vibration, so the phone can hear "I am fine". The alarm joins after 8 s.
            startVibration();
            main.postDelayed(lateAlarm, 8000);
        } else {
            startAlarm();
        }
        tickCountdown();
    }

    private void tickCountdown() {
        if (countdownKind == null) return;
        String language = prefs().getString("language", "hi-IN");
        getSystemService(NotificationManager.class).notify(ID_SOS, sosNotification(language));
        try {
            JSONObject data = new JSONObject();
            data.put("kind", countdownKind);
            data.put("secondsLeft", secondsLeft);
            emit("countdown", data);
        } catch (JSONException ignored) { /* skip event */ }
        if (secondsLeft <= 0) {
            String kind = "check".equals(countdownKind) ? "crash" : countdownKind; // the server knows crash/sos/test
            countdownKind = null;
            stopAlarm();
            sendAlert(kind);
            return;
        }
        secondsLeft--;
        main.postDelayed(tickTask, 1000);
    }

    private void cancelCountdown() {
        if (countdownKind == null) return;
        countdownKind = null;
        main.removeCallbacks(tickTask);
        stopAlarm();
        getSystemService(NotificationManager.class).cancel(ID_SOS);
        emit("countdownEnd", json("outcome", "cancelled"));
        // The detector must not re-trigger on the same event: it has its own cooldown.
    }

    // ---- the alert ----------------------------------------------------------------------------

    private void sendAlert(final String kind) {
        final SharedPreferences p = prefs();
        final String server = server();
        final String language = p.getString("language", "hi-IN");
        final Location fix = lastFix != null ? lastFix : bestLastKnown();
        // The text goes out straight away from the phone's own SIM, with no signal needed beyond the mobile network.
        // A real crash or SOS texts every saved contact. A test, or lenient (experimental) mode, texts only the contacts picked for tests.
        final boolean selected = "test".equals(kind) || p.getBoolean("lenientCrash", false);
        final int texted = autoSms(kind, fix, selected);
        if (fix == null || server == null) {
            emit("alertFailed", json("reason", fix == null ? "no_location" : "no_server"));
            if (texted == 0) offerSms(kind, fix, selected);
            return;
        }
        final String body;
        try {
            JSONObject json = new JSONObject();
            json.put("kind", kind);
            json.put("deviceId", p.getString("deviceId", ""));
            json.put("lat", fix.getLatitude());
            json.put("lng", fix.getLongitude());
            json.put("accuracy", fix.getAccuracy());
            if (fix.hasSpeed()) json.put("speedKmh", Math.round(fix.getSpeed() * 3.6));
            if (crashImpactG > 0 && "crash".equals(kind)) json.put("impactG", crashImpactG);
            json.put("name", p.getString("name", ""));
            json.put("language", language);
            json.put("contacts", recipients(selected));
            body = json.toString();
        } catch (JSONException e) {
            emit("alertFailed", json("reason", "bad_contacts"));
            return;
        }
        if (texted == 0) offerSms(kind, fix, selected); // no automatic text was possible: the phone's own SMS is one tap away
        network.execute(() -> {
            for (int attempt = 0; attempt < 8 && running; attempt++) {
                try {
                    Http.Result result = Http.request("POST", server + "/api/safety/alerts", body);
                    if (result.status == 400 || result.status == 429) { main.post(() -> emit("alertFailed", json("reason", "rejected"))); return; }
                    if (result.ok()) {
                        JSONObject reply = new JSONObject(result.body);
                        alertId = reply.getString("id");
                        ownerToken = reply.getString("ownerToken");
                        viewToken = reply.getString("viewToken");
                        alertKind = kind;
                        alertStartedAt = System.currentTimeMillis();
                        persistAlert();
                        final String dispatch = reply.optString("dispatch", "");
                        final String trackUrl = reply.optString("trackUrl", "");
                        // The first text had only a map link; now the live-tracking link follows, unless a relay is already sending it.
                        if (texted > 0 && !trackUrl.isEmpty() && !"queued".equals(dispatch)) smsContacts(Labels.liveText(language, trackUrl), selected);
                        main.post(() -> {
                            getSystemService(NotificationManager.class).notify(ID_SOS, sentNotification(language, kind, "queued".equals(dispatch)));
                            try {
                                JSONObject data = new JSONObject();
                                data.put("id", alertId);
                                data.put("kind", kind);
                                data.put("dispatch", dispatch);
                                data.put("trackUrl", trackUrl);
                                emit("alert", data);
                            } catch (JSONException ignored) { /* skip event */ }
                            main.postDelayed(this::trail, 10000);
                        });
                        return;
                    }
                } catch (Exception ignored) { /* no signal: try again */ }
                try { Thread.sleep(attempt < 3 ? 4000 : 15000); } catch (InterruptedException e) { return; }
            }
            main.post(() -> emit("alertFailed", json("reason", "network")));
        });
    }

    private void trail() {
        if (alertId == null || !running) return;
        if (System.currentTimeMillis() - alertStartedAt > 60L * 60 * 1000) return; // stop sharing after an hour
        final Location fix = lastFix;
        final String server = server();
        if (fix != null && server != null) {
            final String id = alertId;
            final String token = ownerToken;
            network.execute(() -> {
                try {
                    JSONObject json = new JSONObject();
                    json.put("ownerToken", token);
                    json.put("lat", fix.getLatitude());
                    json.put("lng", fix.getLongitude());
                    json.put("accuracy", fix.getAccuracy());
                    if (fix.hasSpeed()) json.put("speedKmh", Math.round(fix.getSpeed() * 3.6));
                    Http.request("POST", server + "/api/safety/alerts/" + id + "/location", json.toString());
                } catch (Exception ignored) { /* the next update will do */ }
            });
        }
        main.postDelayed(this::trail, 10000);
    }

    private void markSafe() {
        cancelCountdown();
        final String id = alertId;
        final String token = ownerToken;
        final String view = viewToken;
        final String server = server();
        alertId = null;
        ownerToken = null;
        viewToken = null;
        prefs().edit().remove("alertId").remove("ownerToken").remove("viewToken").remove("alertKind").apply();
        if (prefs().getBoolean("smsAutoSent", false)) {
            // The contacts were texted automatically, so tell them the person is fine.
            boolean selected = prefs().getBoolean("smsAutoSelected", false);
            prefs().edit().putBoolean("smsAutoSent", false).apply();
            smsContacts(Labels.safeText(prefs().getString("language", "hi-IN"), prefs().getString("name", "")), selected);
        }
        getSystemService(NotificationManager.class).cancel(ID_SOS);
        if (id != null && server != null) {
            network.execute(() -> {
                try {
                    JSONObject json = new JSONObject();
                    json.put("ownerToken", token);
                    json.put("viewToken", view);
                    json.put("outcome", "safe");
                    Http.request("POST", server + "/api/safety/alerts/" + id + "/resolve", json.toString());
                } catch (Exception ignored) { /* best effort */ }
            });
        }
        emit("alertClosed", json("outcome", "safe"));
    }

    private void persistAlert() {
        prefs().edit().putString("alertId", alertId).putString("ownerToken", ownerToken).putString("viewToken", viewToken).putString("alertKind", alertKind).apply();
    }

    private void restoreAlert() {
        SharedPreferences p = prefs();
        alertId = p.getString("alertId", null);
        ownerToken = p.getString("ownerToken", null);
        viewToken = p.getString("viewToken", null);
        alertKind = p.getString("alertKind", null);
        alertStartedAt = System.currentTimeMillis();
        if (alertId != null) main.postDelayed(this::trail, 10000);
    }

    private Location bestLastKnown() {
        if (!hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)) return null;
        Location best = null;
        for (String provider : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER }) {
            try {
                Location candidate = locations.getLastKnownLocation(provider);
                if (candidate != null && (best == null || candidate.getTime() > best.getTime())) best = candidate;
            } catch (SecurityException | IllegalArgumentException ignored) { /* skip provider */ }
        }
        return best;
    }

    // ---- alarm + notifications ------------------------------------------------------------------

    private final Runnable lateAlarm = () -> { if (countdownKind != null && alarm == null) startAlarm(); };

    private void startVibration() {
        Vibrator vibrator = getSystemService(Vibrator.class);
        if (vibrator != null && vibrator.hasVibrator()) vibrator.vibrate(VibrationEffect.createWaveform(new long[] { 0, 600, 300 }, 0));
    }

    private void startAlarm() {
        if (alarm == null) {
            try { alarm = buildBeep(); alarm.play(); } catch (RuntimeException e) { alarm = null; /* silent is better than a crash */ }
        }
        startVibration();
    }

    /** A sharp high-pitched beep-beep-beep, repeating: 3.2 kHz carries over road noise and is unmistakably an alarm. */
    private static AudioTrack buildBeep() {
        final int rate = 44100;
        final int beepFrames = rate * 150 / 1000;
        final int gapFrames = rate * 110 / 1000;
        final int restFrames = rate * 450 / 1000;
        final int total = 3 * (beepFrames + gapFrames) + restFrames;
        short[] pcm = new short[total];
        int at = 0;
        for (int beep = 0; beep < 3; beep++) {
            for (int i = 0; i < beepFrames; i++) {
                double edge = Math.min(1.0, Math.min(i, beepFrames - i) / (rate * 0.004)); // 4 ms ramps stop clicking
                pcm[at++] = (short) (Math.sin(2 * Math.PI * 3200.0 * i / rate) * edge * 30000);
            }
            at += gapFrames;
        }
        AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(total * 2)
                .build();
        track.write(pcm, 0, total);
        track.setLoopPoints(0, total, -1);
        track.setVolume(AudioTrack.getMaxVolume());
        return track;
    }

    private void stopAlarm() {
        main.removeCallbacks(lateAlarm);
        if (alarm != null) { try { alarm.stop(); alarm.release(); } catch (RuntimeException ignored) { /* already stopped */ } alarm = null; }
        Vibrator vibrator = getSystemService(Vibrator.class);
        if (vibrator != null) vibrator.cancel();
    }

    private void createChannels() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel ride = new NotificationChannel(CH_RIDE, "Ride mode", NotificationManager.IMPORTANCE_LOW);
        ride.setShowBadge(false);
        manager.createNotificationChannel(ride);
        NotificationChannel sos = new NotificationChannel(CH_SOS, "Crash and SOS alerts", NotificationManager.IMPORTANCE_HIGH);
        sos.setSound(null, null); // the alarm plays through the alarm stream, not the notification one
        manager.createNotificationChannel(sos);
    }

    private PendingIntent service(String action, int code) {
        return PendingIntent.getService(this, code, new Intent(this, DriveService.class).setAction(action), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private PendingIntent openApp() {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 20, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification rideNotification() {
        String language = prefs().getString("language", "hi-IN");
        return new Notification.Builder(this, CH_RIDE)
                .setSmallIcon(android.R.drawable.ic_menu_directions)
                .setContentTitle(Labels.rideTitle(language))
                .setContentText(Labels.rideText(language))
                .setOngoing(true)
                .setContentIntent(openApp())
                .addAction(new Notification.Action.Builder(null, Labels.stopLabel(language), service(ACTION_STOP, 21)).build())
                .build();
    }

    private Notification sosNotification(String language) {
        return new Notification.Builder(this, CH_SOS)
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle(Labels.countdownTitle(language, countdownKind))
                .setContentText(Labels.countdownText(language, countdownKind, secondsLeft))
                .setCategory(Notification.CATEGORY_ALARM)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openApp())
                .setFullScreenIntent(openApp(), true) // brings the app up over the lock screen so the countdown is on screen and listening
                .addAction(new Notification.Action.Builder(null, Labels.imOk(language), service(ACTION_CANCEL, 22)).build())
                .build();
    }

    private Notification sentNotification(String language, String kind, boolean relayed) {
        Notification.Builder builder = new Notification.Builder(this, CH_SOS)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(Labels.sentTitle(language, "test".equals(kind)))
                .setContentText(Labels.sentText(language, relayed || "test".equals(kind)))
                .setOngoing(true)
                .setContentIntent(openApp())
                .addAction(new Notification.Action.Builder(null, Labels.imSafe(language), service(ACTION_SAFE, 23)).build());
        return builder.build();
    }

    /** The person's own SMS app, pre-filled for their contacts: works with no data connection and needs one tap. */
    /** The contacts to use: everyone, or only those marked to receive test texts. */
    private JSONArray recipients(boolean selectedOnly) {
        try {
            JSONArray all = new JSONArray(prefs().getString("contacts", "[]"));
            if (!selectedOnly) return all;
            JSONArray picked = new JSONArray();
            for (int i = 0; i < all.length(); i++) if (all.getJSONObject(i).optBoolean("test", false)) picked.put(all.getJSONObject(i));
            return picked;
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    /** Text the saved contacts (and nobody else) from this phone. Returns how many numbers it texted. */
    private int autoSms(String kind, Location fix, boolean selectedOnly) {
        if (fix == null) return 0;
        SharedPreferences p = prefs();
        boolean test = "test".equals(kind);
        String language = p.getString("language", "hi-IN");
        String text = test ? Labels.testSmsText(language, p.getString("name", ""), fix.getLatitude(), fix.getLongitude())
                : Labels.smsText(language, p.getString("name", ""), kind, fix.getLatitude(), fix.getLongitude());
        int count = smsContacts(text, selectedOnly);
        if (count > 0) {
            if (!test) p.edit().putBoolean("smsAutoSent", true).putBoolean("smsAutoSelected", selectedOnly).apply();
            emit("smsSent", json("count", count));
        }
        return count;
    }

    /** Send one text to each recipient. Returns the number of contacts it was handed to the network for. */
    private int smsContacts(String text, boolean selectedOnly) {
        if (checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) return 0;
        try {
            JSONArray contacts = recipients(selectedOnly);
            SmsManager sms = Build.VERSION.SDK_INT >= 31 ? getSystemService(SmsManager.class) : SmsManager.getDefault();
            if (sms == null) return 0;
            ArrayList<String> parts = sms.divideMessage(text);
            int sent = 0;
            for (int i = 0; i < contacts.length(); i++) {
                String phone = contacts.getJSONObject(i).optString("phone", "");
                if (phone.isEmpty()) continue;
                try {
                    sms.sendMultipartTextMessage(phone, null, parts, null, null);
                    sent++;
                } catch (RuntimeException ignored) { /* this number failed: try the others */ }
            }
            return sent;
        } catch (JSONException | RuntimeException e) {
            return 0;
        }
    }

    private void offerSms(String kind, Location fix, boolean selectedOnly) {
        if ("test".equals(kind) || fix == null) return;
        SharedPreferences p = prefs();
        String language = p.getString("language", "hi-IN");
        try {
            JSONArray contacts = recipients(selectedOnly);
            StringBuilder numbers = new StringBuilder();
            for (int i = 0; i < contacts.length(); i++) {
                if (i > 0) numbers.append(',');
                numbers.append(contacts.getJSONObject(i).getString("phone"));
            }
            if (numbers.length() == 0) return;
            Intent sms = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(numbers.toString(), ",+")));
            sms.putExtra("sms_body", Labels.smsText(language, p.getString("name", ""), kind, fix.getLatitude(), fix.getLongitude()));
            sms.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent send = PendingIntent.getActivity(this, 24, sms, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification notification = new Notification.Builder(this, CH_SOS)
                    .setSmallIcon(android.R.drawable.ic_dialog_alert)
                    .setContentTitle(Labels.sentTitle(language, false))
                    .setContentText(Labels.sentText(language, false))
                    .setContentIntent(send)
                    .setAutoCancel(true)
                    .addAction(new Notification.Action.Builder(null, Labels.sendSms(language), send).build())
                    .build();
            getSystemService(NotificationManager.class).notify(ID_SOS + 1, notification);
        } catch (JSONException ignored) { /* no usable contacts */ }
    }

    // ---- small helpers ----------------------------------------------------------------------------

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    private String server() {
        String url = prefs().getString("serverUrl", "");
        return url.isEmpty() ? null : url.replaceAll("/+$", "");
    }

    private boolean hasPermission(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    private static JSONObject json(String key, Object value) {
        JSONObject out = new JSONObject();
        try { out.put(key, value); } catch (JSONException ignored) { /* key is never null */ }
        return out;
    }

    private void emit(String event, JSONObject data) {
        Bridge listener = bridge;
        if (listener != null) listener.emit(event, data);
    }
}
