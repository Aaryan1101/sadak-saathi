package org.sadaksaathi.app;

/**
 * Notices rough road under a moving vehicle: a short jolt of 1.4 g to just under the crash level,
 * while travelling at 15 km/h or more. Each jolt gets a strength of 1 (rough), 2 (hard) or 3 (severe).
 *
 * Honest limit: a designed speed breaker feels the same as a pothole. That is why bumps only ever
 * warn other drivers once several phones agree, and never become a complaint on their own.
 */
public final class BumpDetector {

    public static final class Bump {
        public final long timeMs;
        public final int strength;
        public final double peakG;
        public final double speedKmh;
        Bump(long timeMs, int strength, double peakG, double speedKmh) { this.timeMs = timeMs; this.strength = strength; this.peakG = peakG; this.speedKmh = speedKmh; }
    }

    static final double START_G = 1.4;
    static final double END_G = 0.8;
    static final double MAX_G = CrashDetector.IMPACT_G;
    static final double MIN_SPEED_MPS = 15 / 3.6;
    static final long MAX_BURST_MS = 500;
    static final long DEBOUNCE_MS = 2500;

    private double speed = 0;
    private long speedAt = Long.MIN_VALUE;
    private boolean inBurst = false;
    private long burstStart;
    private double peak;
    private long quietSince;
    private long lastEmit = Long.MIN_VALUE;

    public void onLocation(long t, double speedMps) {
        speed = speedMps;
        speedAt = t;
    }

    public Bump onAccel(long t, double g) {
        boolean moving = speedAt != Long.MIN_VALUE && t - speedAt < 3000 && speed >= MIN_SPEED_MPS;
        if (!inBurst) {
            if (g >= START_G && moving) {
                inBurst = true;
                burstStart = t;
                peak = g;
                quietSince = Long.MIN_VALUE;
            }
            return null;
        }
        if (g > peak) peak = g;
        if (g < END_G) {
            if (quietSince == Long.MIN_VALUE) quietSince = t;
        } else {
            quietSince = Long.MIN_VALUE;
        }
        boolean ended = (quietSince != Long.MIN_VALUE && t - quietSince >= 100) || t - burstStart > MAX_BURST_MS;
        if (!ended) return null;
        inBurst = false;
        if (peak >= MAX_G) return null;                       // that is an impact, not a road
        if (lastEmit != Long.MIN_VALUE && t - lastEmit < DEBOUNCE_MS) return null;
        lastEmit = t;
        int strength = peak < 2.0 ? 1 : peak < 3.0 ? 2 : 3;
        return new Bump(burstStart, strength, peak, speed * 3.6);
    }
}
