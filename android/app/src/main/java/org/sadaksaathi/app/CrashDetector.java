package org.sadaksaathi.app;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * Decides whether the phone just lived through a road crash.
 *
 * Inputs are only (1) the size of the phone's acceleration in g with gravity removed, about 50 times
 * a second, and (2) the GPS speed about once a second. Nothing else is recorded.
 *
 * A crash is reported only when ALL of these hold:
 *  - the vehicle was really moving (at least 20 km/h) in the seconds before,
 *  - there was one violent jolt (4 g or more, far above a pothole or a dropped phone's cousin),
 *  - the vehicle's speed collapsed within about two seconds (braking for a signal after a big pothole
 *    is slower than a crash),
 *  - and it then stayed stopped (3 m/s or less) for the next few seconds.
 * A phone that falls while the vehicle keeps going, a pothole, a speed breaker and hard braking
 * therefore do not qualify. If GPS is lost, a harder jolt (6 g) followed by complete stillness counts.
 *
 * These thresholds are reasoned defaults, NOT validated on real crashes; see SAFETY.md. Pure Java so
 * they can be tested with simulated drives.
 */
public final class CrashDetector {

    public static final class Event {
        public final long timeMs;
        public final double impactG;
        public final double preSpeedKmh;
        Event(long timeMs, double impactG, double preSpeedKmh) { this.timeMs = timeMs; this.impactG = impactG; this.preSpeedKmh = preSpeedKmh; }
    }

    // Tunable defaults.
    static final double IMPACT_G = 4.0;
    static final double IMPACT_NO_GPS_G = 6.0;
    static final double MIN_PRE_SPEED_MPS = 20 / 3.6;
    static final double STOPPED_MPS = 3.0;
    static final long LOOKBACK_MS = 6000;
    static final long SETTLE_MS = 2500;
    static final long DROP_MS = 2500;
    static final double DROP_RATIO = 0.4;
    static final long CONFIRM_MS = 6000;
    static final long COOLDOWN_MS = 90000;
    static final double STILL_G = 0.35;

    private static final class Sample { final long t; final double v; Sample(long t, double v) { this.t = t; this.v = v; } }

    private final ArrayDeque<Sample> speeds = new ArrayDeque<>();
    private long lastSpeedAt = Long.MIN_VALUE;
    private long cooldownUntil = Long.MIN_VALUE;

    private boolean pending = false;
    private long impactAt;
    private double impactG;
    private double preSpeed;
    private boolean dropped;
    private boolean movedAfter;
    private boolean shakyAfter;
    private int stoppedSamples;

    /** Feed a GPS speed (metres per second). Returns an Event the moment a crash is confirmed. */
    public Event onLocation(long t, double speedMps) {
        speeds.addLast(new Sample(t, speedMps));
        lastSpeedAt = t;
        prune(t);
        if (pending && t > impactAt && t - impactAt <= DROP_MS && speedMps <= Math.max(STOPPED_MPS, DROP_RATIO * preSpeed)) dropped = true;
        if (pending && t - impactAt > SETTLE_MS) {
            if (speedMps > STOPPED_MPS) movedAfter = true; else stoppedSamples++;
        }
        return settle(t);
    }

    /** Feed the acceleration magnitude in g, gravity removed. Returns an Event when a crash is confirmed. */
    public Event onAccel(long t, double g) {
        prune(t);
        if (pending) {
            if (t - impactAt > SETTLE_MS && g > STILL_G) shakyAfter = true;
            return settle(t);
        }
        if (t < cooldownUntil || g < IMPACT_G) return null;

        double recentMax = maxSpeedSince(t - LOOKBACK_MS);
        boolean haveGps = lastSpeedAt != Long.MIN_VALUE && t - lastSpeedAt <= LOOKBACK_MS;
        if (haveGps) {
            if (recentMax < MIN_PRE_SPEED_MPS) return null; // not driving: a dropped phone, a parked bump
        } else {
            // No recent GPS (tunnel, flyover): only a very hard jolt counts, and it is judged on stillness alone.
            if (g < IMPACT_NO_GPS_G) return null;
            recentMax = MIN_PRE_SPEED_MPS;
        }
        pending = true;
        impactAt = t;
        impactG = g;
        preSpeed = recentMax;
        dropped = false;
        movedAfter = false;
        shakyAfter = false;
        stoppedSamples = 0;
        return null;
    }

    private Event settle(long t) {
        if (!pending || t - impactAt < CONFIRM_MS) return null;
        pending = false;
        boolean confirmed;
        if (movedAfter) confirmed = false;                                 // it kept going: a bump or a drop
        else if (stoppedSamples > 0) confirmed = dropped;                  // jolt, speed collapsed, stayed stopped
        else confirmed = impactG >= IMPACT_NO_GPS_G && !shakyAfter;        // no GPS to judge by: a very hard jolt and stillness
        if (!confirmed) return null;
        cooldownUntil = t + COOLDOWN_MS;
        return new Event(impactAt, impactG, preSpeed * 3.6);
    }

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
