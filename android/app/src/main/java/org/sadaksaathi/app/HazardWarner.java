package org.sadaksaathi.app;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Picks the one known road problem worth speaking about right now: ahead of the vehicle, close enough, not said recently. */
public final class HazardWarner {

    public static final class Hazard {
        public final String key;
        public final String category;
        public final String severity;
        public final double lat;
        public final double lng;
        public Hazard(String key, String category, String severity, double lat, double lng) {
            this.key = key; this.category = category; this.severity = severity; this.lat = lat; this.lng = lng;
        }
    }

    /** What to say: the hazard and a rounded distance. */
    public static final class Warning {
        public final Hazard hazard;
        public final int metres;
        Warning(Hazard hazard, int metres) { this.hazard = hazard; this.metres = metres; }
    }

    static final double MIN_SPEED_MPS = 3.0;
    static final double CONE_DEGREES = 40;
    static final double MIN_DISTANCE_M = 30;
    static final long REPEAT_MS = 10 * 60 * 1000;

    private final Map<String, Long> said = new HashMap<>();

    static double distanceMeters(double lat1, double lng1, double lat2, double lng2) {
        double rad = Math.PI / 180;
        double a = Math.pow(Math.sin((lat2 - lat1) * rad / 2), 2)
                + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.pow(Math.sin((lng2 - lng1) * rad / 2), 2);
        return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    static double bearingDegrees(double lat1, double lng1, double lat2, double lng2) {
        double rad = Math.PI / 180;
        double y = Math.sin((lng2 - lng1) * rad) * Math.cos(lat2 * rad);
        double x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lng2 - lng1) * rad);
        return (Math.atan2(y, x) / rad + 360) % 360;
    }

    static double angleDiff(double a, double b) {
        double diff = Math.abs(a - b) % 360;
        return diff > 180 ? 360 - diff : diff;
    }

    /** Returns the warning to speak now, or null. bearing is the direction of travel in degrees (negative = unknown). */
    public Warning next(double lat, double lng, double bearing, double speedMps, long nowMs, List<Hazard> hazards) {
        if (bearing < 0 || speedMps < MIN_SPEED_MPS) return null;
        // About nine seconds of road ahead, never less than 120 m nor more than 400 m.
        double reach = Math.min(400, Math.max(120, speedMps * 9));
        Hazard best = null;
        double bestDistance = Double.MAX_VALUE;
        for (Hazard hazard : hazards) {
            Long before = said.get(hazard.key);
            if (before != null && nowMs - before < REPEAT_MS) continue;
            double distance = distanceMeters(lat, lng, hazard.lat, hazard.lng);
            if (distance < MIN_DISTANCE_M || distance > reach) continue;
            if (angleDiff(bearing, bearingDegrees(lat, lng, hazard.lat, hazard.lng)) > CONE_DEGREES) continue;
            if (distance < bestDistance) { best = hazard; bestDistance = distance; }
        }
        if (best == null) return null;
        said.put(best.key, nowMs);
        if (said.size() > 500) said.clear();
        return new Warning(best, (int) (Math.round(bestDistance / 50.0) * 50));
    }
}
