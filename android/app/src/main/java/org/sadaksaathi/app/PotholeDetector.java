package org.sadaksaathi.app;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * Recognises the signature of a pothole under a moving vehicle, from the VERTICAL acceleration
 * (gravity direction, positive = up, in g) of the phone.
 *
 * A pothole is a dip then a rebound: the wheel drops in (vertical acceleration falls below zero, towards
 * free fall), then the far edge throws it back up (a sharp positive spike). A speed breaker is the opposite
 * order: up first, then down. A kerb or a phone being bumped is a spike with no dip.
 *
 * Filters, in order:
 *  1. travelling between 15 and 70 km/h, GPS fresh;
 *  2. the shape: dip, then a rebound within 300 ms, no rise in the 300 ms before the dip;
 *  3. size relative to the road: both must clear fixed floors AND a multiple of the recent road roughness,
 *     so cobbles and rough tarmac do not make every jolt a pothole;
 *  4. the whole event is over within 450 ms;
 *  5. the phone was not being handled: the gyroscope must stay under 180 deg/s around the event;
 *  6. no strip: three or more candidates within 3 s on either side means a speed-breaker strip or a rough
 *     patch, so none of them is reported;
 *  7. one report per 2.5 s.
 * A candidate is held for {@link #HOLD_MS} before it is released so that rule 6 can see what follows it.
 *
 * Thresholds are reasoned defaults, not validated on real roads. Pure Java so simulated drives can test it.
 */
public final class PotholeDetector {

    public static final class Pothole {
        public final long timeMs;
        public final double dipG;
        public final double reboundG;
        public final double speedKmh;
        Pothole(long timeMs, double dipG, double reboundG, double speedKmh) { this.timeMs = timeMs; this.dipG = dipG; this.reboundG = reboundG; this.speedKmh = speedKmh; }
    }

    static final double MIN_SPEED_MPS = 15 / 3.6;
    static final double MAX_SPEED_MPS = 70 / 3.6;
    static final long FRESH_GPS_MS = 3000;
    static final double DIP_FLOOR_G = 0.35;
    static final double REBOUND_FLOOR_G = 1.0;
    static final double DIP_ROUGHNESS_X = 2.5;
    static final double REBOUND_ROUGHNESS_X = 3.5;
    static final double MAX_REBOUND_G = 5.0;
    static final long DIP_TO_REBOUND_MS = 300;
    static final long RISE_LOOKBACK_MS = 300;
    static final long RISE_LOOKBACK_MAX_MS = 1000;
    static final double AXLE_SPAN_M = 4.5;            // front wheel to rear wheel, with margin: the rear wheels meet the bump this much later
    static final double RISE_G = 0.6;
    static final long MAX_EVENT_MS = 450;
    static final double HANDLING_DPS = 180;
    static final long GYRO_WINDOW_MS = 300;
    static final long STRIP_WINDOW_MS = 3000;
    static final int STRIP_COUNT = 3;
    static final long HOLD_MS = 3000;
    static final long DEBOUNCE_MS = 2500;
    static final double ROUGHNESS_ALPHA = 0.004;      // about a 5 s memory at 50 Hz

    private static final class Candidate {
        final long t; final double dip; final double rebound; final double speed;
        Candidate(long t, double dip, double rebound, double speed) { this.t = t; this.dip = dip; this.rebound = rebound; this.speed = speed; }
    }
    private static final class Sample { final long t; final double v; Sample(long t, double v) { this.t = t; this.v = v; } }

    private double speed = 0;
    private long speedAt = Long.MIN_VALUE;
    private double roughMeanSquare = 0.01;
    private final ArrayDeque<Sample> spins = new ArrayDeque<>();
    private final ArrayDeque<Sample> recent = new ArrayDeque<>();   // last 400 ms of vertical samples
    private final List<Candidate> held = new ArrayList<>();
    private final List<Long> allCandidateTimes = new ArrayList<>();
    private long lastEmit = Long.MIN_VALUE;

    // dip / rebound tracking
    private boolean inDip = false;
    private long dipStart;
    private long dipEnd;
    private double dipMin;
    private boolean inRebound = false;
    private double reboundPeak;
    private long reboundAt;

    public void onLocation(long t, double speedMps) { speed = speedMps; speedAt = t; }

    public void onGyro(long t, double dps) {
        spins.addLast(new Sample(t, Math.abs(dps)));
        while (!spins.isEmpty() && t - spins.peekFirst().t > 2000) spins.removeFirst();
    }

    /** Feed signed vertical acceleration in g, gravity removed. Returns a pothole once it has been held and cleared. */
    public Pothole onVertical(long t, double v) {
        recent.addLast(new Sample(t, v));
        while (!recent.isEmpty() && t - recent.peekFirst().t > RISE_LOOKBACK_MAX_MS) recent.removeFirst();

        boolean moving = speedAt != Long.MIN_VALUE && t - speedAt <= FRESH_GPS_MS && speed >= MIN_SPEED_MPS && speed <= MAX_SPEED_MPS;
        double rough = Math.sqrt(roughMeanSquare);
        boolean quiet = Math.abs(v) < Math.max(0.5, 2 * rough);
        if (quiet && !inDip && !inRebound) roughMeanSquare += ROUGHNESS_ALPHA * (v * v - roughMeanSquare);

        if (!moving) { inDip = false; inRebound = false; }
        else track(t, v, rough);

        return release(t);
    }

    private void track(long t, double v, double rough) {
        double dipNeeded = Math.max(DIP_FLOOR_G, DIP_ROUGHNESS_X * rough);
        double reboundNeeded = Math.max(REBOUND_FLOOR_G, REBOUND_ROUGHNESS_X * rough);
        if (inRebound) {
            if (v > reboundPeak) { reboundPeak = v; reboundAt = t; }
            if (v < 0.4 || t - dipStart > MAX_EVENT_MS) finish(t, reboundNeeded, dipNeeded);
            return;
        }
        if (inDip) {
            if (v < dipMin) dipMin = v;
            if (v <= -0.1) dipEnd = t;
            if (v >= reboundNeeded * 0.6 && t - dipEnd <= DIP_TO_REBOUND_MS) {
                inRebound = true;
                reboundPeak = v;
                reboundAt = t;
            } else if (t - dipEnd > DIP_TO_REBOUND_MS) {
                inDip = false;
            }
            return;
        }
        if (v <= -dipNeeded) {
            // A rise just before the drop is a speed breaker (up, then down), not a pothole.
            long lookback = riseLookbackMs();
            for (Sample s : recent) if (s.t >= t - lookback && s.v >= RISE_G) return;
            inDip = true;
            dipStart = t;
            dipEnd = t;
            dipMin = v;
        }
    }

    /**
     * Over a speed breaker the front wheels go up and down, then the rear wheels go up and down. The rear pair's
     * "down" looks like a pothole's dip. It follows the front pair's rise by the wheelbase divided by speed, which
     * is longer the slower you go, and people slow down for breakers. So look back further at low speed.
     */
    private long riseLookbackMs() {
        double mps = Math.max(speed, 2.0);
        long ms = (long) (AXLE_SPAN_M / mps * 1000) + 150;
        return Math.max(RISE_LOOKBACK_MS, Math.min(RISE_LOOKBACK_MAX_MS, ms));
    }

    private void finish(long t, double reboundNeeded, double dipNeeded) {
        inDip = false;
        inRebound = false;
        if (reboundPeak < reboundNeeded || reboundPeak > MAX_REBOUND_G || -dipMin < dipNeeded) return;
        if (reboundAt - dipStart > MAX_EVENT_MS) return;
        for (Sample s : spins) if (s.t >= dipStart - GYRO_WINDOW_MS && s.t <= reboundAt + GYRO_WINDOW_MS && s.v >= HANDLING_DPS) return;
        allCandidateTimes.add(dipStart);
        held.add(new Candidate(dipStart, -dipMin, reboundPeak, speed * 3.6));
    }

    private Pothole release(long t) {
        while (!allCandidateTimes.isEmpty() && t - allCandidateTimes.get(0) > STRIP_WINDOW_MS * 3) allCandidateTimes.remove(0);
        if (held.isEmpty()) return null;
        Candidate oldest = held.get(0);
        if (t - oldest.t < HOLD_MS) return null;
        held.remove(0);
        int near = 0;
        for (long other : allCandidateTimes) if (Math.abs(other - oldest.t) <= STRIP_WINDOW_MS) near++;
        if (near >= STRIP_COUNT) return null;
        if (lastEmit != Long.MIN_VALUE && oldest.t - lastEmit < DEBOUNCE_MS) return null;
        lastEmit = oldest.t;
        return new Pothole(oldest.t, oldest.dip, oldest.rebound, oldest.speed);
    }
}
