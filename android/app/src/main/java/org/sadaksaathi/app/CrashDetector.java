package org.sadaksaathi.app;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * Decides whether the phone just lived through a road crash, by weighing evidence instead of demanding
 * that every signal be present. A missing signal (no GPS in a tunnel, a phone with no gyroscope) simply
 * adds nothing and is left out of the total, so it can never veto a crash by itself. Only evidence that
 * points the other way (the vehicle carried on moving) subtracts.
 *
 * Inputs: the size of the acceleration in g with gravity removed (about 50 a second), the GPS speed
 * (about once a second) and, when the phone has one, the rotation rate in degrees per second.
 * A jolt of {@link #TRIGGER_G} or more opens a short window; the score is worked out when it closes.
 *
 * Two situations are scored differently:
 *  - MOVING: the vehicle was travelling (or speed is unknown). Evidence: impact size, speed before,
 *    speed collapse, stillness afterwards, violent rotation. "Kept going afterwards" subtracts.
 *  - STATIONARY: the vehicle was stopped or crawling when something hit it (a rear-end hit at a signal).
 *    Evidence: impact size, a shove (speed jump or violent rotation), stillness afterwards, and a recent trip.
 *    A stopped phone that is merely dropped has no shove, so it stays below the bar.
 *
 * A high score goes straight to the countdown; a middling one still opens the same countdown but is flagged
 * {@code confirmFirst}, and a stationary hit is always confirm-first. The countdown is the "are you okay?"
 * question: nobody is messaged unless it runs out unanswered.
 *
 * These weights and thresholds are reasoned defaults, NOT validated on real crashes; see SAFETY.md. Pure Java so
 * they can be tested with simulated drives.
 */
public final class CrashDetector {

    public static final class Event {
        public final long timeMs;
        public final double impactG;
        public final double preSpeedKmh;
        /** 0-100: how much of the available evidence agreed. */
        public final int score;
        /** True when the vehicle was stopped or crawling and something else hit it. */
        public final boolean stationary;
        /** True when the evidence is good but not overwhelming: ask "are you okay?" at full length before alerting. */
        public final boolean confirmFirst;
        Event(long timeMs, double impactG, double preSpeedKmh, int score, boolean stationary, boolean confirmFirst) {
            this.timeMs = timeMs; this.impactG = impactG; this.preSpeedKmh = preSpeedKmh;
            this.score = score; this.stationary = stationary; this.confirmFirst = confirmFirst;
        }
    }

    // Tunable defaults.
    static final double TRIGGER_G = 3.0;            // a jolt below this is never a crash candidate
    static final double FULL_IMPACT_G = 8.0;        // impact evidence is complete from here
    static final double MIN_PRE_SPEED_MPS = 20 / 3.6;
    static final double SLOW_MPS = 8 / 3.6;         // below this before the hit = stationary path
    static final double STOPPED_MPS = 3.0;
    static final long LOOKBACK_MS = 6000;
    static final long STOPPED_FOR_MS = 4000;
    static final long FRESH_GPS_MS = 3000;          // a fix older than this is treated as no GPS
    static final long SETTLE_MS = 2500;
    static final long DROP_MS = 2500;
    static final double DROP_RATIO = 0.4;
    static final double PARTIAL_DROP_RATIO = 0.7;
    static final long CONFIRM_MS = 6000;
    static final long BURST_MS = 200;
    static final long COOLDOWN_MS = 90000;
    static final double LENIENT_G = 2.5;
    static final long LENIENT_COOLDOWN_MS = 8000;
    static final long TRIP_MS = 5 * 60 * 1000;
    static final double STILL_G = 0.35;
    static final double SHOVE_MPS = 2.5;
    static final double SHOVE_PARTIAL_MPS = 1.5;
    static final double SPIN_DPS = 300;
    static final double SPIN_PARTIAL_DPS = 150;
    static final long SPIN_WINDOW_MS = 1000;
    static final int MOVING_REPORT = 60;
    static final int MOVING_DIRECT = 80;
    static final int STATIONARY_REPORT = 80;

    private static final class Sample { final long t; final double v; Sample(long t, double v) { this.t = t; this.v = v; } }

    private final ArrayDeque<Sample> speeds = new ArrayDeque<>();
    private final ArrayDeque<Sample> spins = new ArrayDeque<>();
    private long lastSpeedAt = Long.MIN_VALUE;
    private double lastSpeed = 0;
    private long lastMovingAt = Long.MIN_VALUE;
    private long cooldownUntil = Long.MIN_VALUE;
    private boolean gyroSeen = false;
    private boolean lenient = false;

    /**
     * Experimental: any jolt of {@link #LENIENT_G} or more is reported at once, with no evidence needed, so a
     * thrown, dropped or caught phone starts the "Are you okay?" countdown. For demos and for trying the alarm.
     */
    public void setLenient(boolean on) { lenient = on; }

    // The window opened by a jolt.
    private boolean pending = false;
    private long impactAt;
    private double impactG;
    private double preSpeed;
    private boolean haveGps;
    private boolean stationary;
    private boolean recentTrip;
    private double minSpeedInDrop;
    private double maxSpeedInShove;
    private boolean sawSpeedAfter;
    private boolean movedAfter;
    private double lastSpeedAfter;
    private int quietSamples;
    private int totalSamples;

    /** Feed a GPS speed (metres per second). Returns an Event the moment a crash is judged likely. */
    public Event onLocation(long t, double speedMps) {
        speeds.addLast(new Sample(t, speedMps));
        lastSpeedAt = t;
        lastSpeed = speedMps;
        if (speedMps >= SLOW_MPS) lastMovingAt = t;
        prune(t);
        if (pending && t >= impactAt) {
            sawSpeedAfter = true;
            lastSpeedAfter = speedMps;
            if (t - impactAt <= DROP_MS && speedMps < minSpeedInDrop) minSpeedInDrop = speedMps;
            if (t - impactAt <= 3000 && speedMps > maxSpeedInShove) maxSpeedInShove = speedMps;
            if (t - impactAt > SETTLE_MS && speedMps > STOPPED_MPS) movedAfter = true;
        }
        return settle(t);
    }

    /** Feed the rotation rate in degrees per second. Optional: phones without a gyroscope just never call this. */
    public void onGyro(long t, double degreesPerSecond) {
        gyroSeen = true;
        spins.addLast(new Sample(t, Math.abs(degreesPerSecond)));
        while (!spins.isEmpty() && t - spins.peekFirst().t > 4000) spins.removeFirst();
    }

    /** Feed the acceleration magnitude in g, gravity removed. Returns an Event when a crash is judged likely. */
    public Event onAccel(long t, double g) {
        prune(t);
        if (pending) {
            if (t - impactAt <= BURST_MS && g > impactG) impactG = g;
            if (t - impactAt > SETTLE_MS) {
                totalSamples++;
                if (g <= STILL_G) quietSamples++;
            }
            return settle(t);
        }
        if (lenient && t >= cooldownUntil && g >= LENIENT_G) {
            cooldownUntil = t + LENIENT_COOLDOWN_MS;
            boolean fresh = lastSpeedAt != Long.MIN_VALUE && t - lastSpeedAt <= FRESH_GPS_MS;
            return new Event(t, g, fresh ? lastSpeed * 3.6 : 0, 100, false, true);
        }
        if (t < cooldownUntil || g < TRIGGER_G) return null;

        haveGps = lastSpeedAt != Long.MIN_VALUE && t - lastSpeedAt <= FRESH_GPS_MS;
        stationary = haveGps && maxSpeedSince(t - STOPPED_FOR_MS) < SLOW_MPS; // been stopped a few seconds, not just stopped by this hit
        preSpeed = !haveGps ? 0 : stationary ? lastSpeed : maxSpeedSince(t - LOOKBACK_MS);
        recentTrip = lastMovingAt != Long.MIN_VALUE && t - lastMovingAt <= TRIP_MS;
        pending = true;
        impactAt = t;
        impactG = g;
        minSpeedInDrop = Double.MAX_VALUE;
        maxSpeedInShove = 0;
        sawSpeedAfter = false;
        movedAfter = false;
        lastSpeedAfter = 0;
        quietSamples = 0;
        totalSamples = 0;
        return null;
    }

    private Event settle(long t) {
        if (!pending || t - impactAt < CONFIRM_MS) return null;
        pending = false;

        double points = 0;
        double available = 0;

        // Impact size: always available.
        points += 40 * clamp((impactG - TRIGGER_G) / (FULL_IMPACT_G - TRIGGER_G));
        available += 40;

        // Stillness afterwards: from the accelerometer, and from GPS when it reports.
        double quiet = totalSamples > 0 ? (double) quietSamples / totalSamples : 0;
        boolean stoppedAtEnd = !sawSpeedAfter || lastSpeedAfter <= STOPPED_MPS;
        available += 20;
        if (stoppedAtEnd && !(movedAfter && !stationary)) points += 20 * quiet;

        double spin = spinPeak();

        if (stationary) {
            // A shove: the stopped vehicle was pushed (speed jump) or flung round (violent rotation).
            double jump = sawSpeedAfter ? maxSpeedInShove - preSpeed : 0;
            double shove = Math.max(jump >= SHOVE_MPS ? 1 : jump >= SHOVE_PARTIAL_MPS ? 0.5 : 0,
                    spin >= SPIN_DPS ? 1 : spin >= SPIN_PARTIAL_DPS ? 0.5 : 0);
            points += 25 * shove;
            available += 25;
            // It only counts as a road crash if this phone was recently on a trip.
            points += recentTrip ? 15 : 0;
            available += 15;
        } else {
            if (haveGps && sawSpeedAfter) {
                points += 20 * clamp((preSpeed * 3.6 - 5) / 15);
                available += 20;
                if (preSpeed * 3.6 >= 8) {
                    // Speed collapse right after the jolt. No GPS fix afterwards adds nothing but costs nothing.
                    if (minSpeedInDrop != Double.MAX_VALUE) {
                        if (minSpeedInDrop <= Math.max(STOPPED_MPS, DROP_RATIO * preSpeed)) points += 20;
                        else if (minSpeedInDrop <= PARTIAL_DROP_RATIO * preSpeed) points += 10;
                        available += 20;
                    }
                }
                if (movedAfter) points -= 40;       // it kept going: a bump or a drop, not a crash
            } else if (!sawSpeedAfter && totalSamples > 0 && quiet < 0.3) {
                points -= 30;                        // no GPS, and the phone kept being thrown about
            }
            if (gyroSeen) {
                points += 15 * (spin >= SPIN_DPS ? 1 : spin >= SPIN_PARTIAL_DPS ? 0.5 : 0);
                available += 15;
            }
        }

        int score = (int) Math.round(clamp(points / available) * 100);
        int bar = stationary ? STATIONARY_REPORT : MOVING_REPORT;
        if (score < bar) return null;
        cooldownUntil = t + COOLDOWN_MS;
        boolean confirmFirst = stationary || score < MOVING_DIRECT;
        return new Event(impactAt, impactG, preSpeed * 3.6, score, stationary, confirmFirst);
    }

    private double spinPeak() {
        double peak = 0;
        for (Sample sample : spins) {
            if (sample.t >= impactAt - SPIN_WINDOW_MS / 2 && sample.t <= impactAt + SPIN_WINDOW_MS && sample.v > peak) peak = sample.v;
        }
        return peak;
    }

    private static double clamp(double value) { return value < 0 ? 0 : value > 1 ? 1 : value; }

    private void prune(long t) {
        while (!speeds.isEmpty() && t - speeds.peekFirst().t > LOOKBACK_MS * 2) speeds.removeFirst();
    }

    private double maxSpeedSince(long from) {
        double max = 0;
        Iterator<Sample> it = speeds.iterator();
        while (it.hasNext()) {
            Sample sample = it.next();
            if (sample.t >= from && sample.v > max) max = sample.v;
        }
        return max;
    }
}
