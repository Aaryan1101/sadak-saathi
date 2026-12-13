import java.util.ArrayList;
import java.util.List;
import org.sadaksaathi.app.BumpDetector;
import org.sadaksaathi.app.CrashDetector;
import org.sadaksaathi.app.HazardWarner;

/** Simulated drives for the detectors. Run: scripts/test-android-logic.sh */
public class LogicTest {
    static int passed = 0;
    static int failed = 0;

    static void check(String name, boolean ok) {
        if (ok) passed++; else { failed++; System.out.println("FAIL " + name); }
    }

    /** One scenario: speed(t) in m/s, extra g(t) over a quiet 0.05 g baseline, run 50 Hz accel + 1 Hz GPS. */
    interface Fn { double at(long t); }

    static List<CrashDetector.Event> crash(long lengthMs, Fn speed, Fn g, boolean gps, long gpsLostFrom) {
        CrashDetector d = new CrashDetector();
        List<CrashDetector.Event> out = new ArrayList<>();
        for (long t = 0; t <= lengthMs; t += 20) {
            if (gps && t % 1000 == 0 && t < gpsLostFrom) { CrashDetector.Event e = d.onLocation(t, speed.at(t)); if (e != null) out.add(e); }
            CrashDetector.Event e = d.onAccel(t, g.at(t));
            if (e != null) out.add(e);
        }
        return out;
    }

    static List<BumpDetector.Bump> bumps(long lengthMs, Fn speed, Fn g) {
        BumpDetector d = new BumpDetector();
        List<BumpDetector.Bump> out = new ArrayList<>();
        for (long t = 0; t <= lengthMs; t += 20) {
            if (t % 1000 == 0) d.onLocation(t, speed.at(t));
            BumpDetector.Bump b = d.onAccel(t, g.at(t));
            if (b != null) out.add(b);
        }
        return out;
    }

    static Fn jolt(long at, long width, double peak) { return t -> (t >= at && t < at + width) ? peak : 0.05; }

    public static void main(String[] args) {
        double kmh50 = 50 / 3.6;

        // ---- crash: the real thing ----
        Fn stopsAtImpact = t -> t < 10000 ? kmh50 : 0;
        List<CrashDetector.Event> real = crash(25000, stopsAtImpact, jolt(10000, 80, 6.4), true, Long.MAX_VALUE);
        check("a real crash is reported once", real.size() == 1);
        check("it reports the jolt and the speed before", real.size() == 1 && real.get(0).impactG > 6 && Math.abs(real.get(0).preSpeedKmh - 50) < 1);
        check("and the time of the jolt", real.size() == 1 && real.get(0).timeMs == 10000);

        // Survivor walks away: GPS shows walking pace, still counts as stopped.
        Fn walksAway = t -> t < 10000 ? kmh50 : (t < 13000 ? 0 : 1.5);
        check("a rider who gets up and walks around is still reported", crash(25000, walksAway, jolt(10000, 80, 5.0), true, Long.MAX_VALUE).size() == 1);

        // ---- things that must NOT alarm ----
        check("a pothole at speed (3.2 g, keeps going)", crash(25000, t -> kmh50, jolt(10000, 100, 3.2), true, Long.MAX_VALUE).isEmpty());
        check("hard braking 50 -> 0 km/h without a jolt", crash(25000, t -> t < 10000 ? kmh50 : Math.max(0, kmh50 - (t - 10000) / 1000.0 * 5.0), t -> t > 10000 && t < 13000 ? 0.7 : 0.05, true, Long.MAX_VALUE).isEmpty());
        check("a phone dropped while parked", crash(25000, t -> 0, jolt(10000, 60, 9.0), true, Long.MAX_VALUE).isEmpty());
        check("a phone dropped while the vehicle keeps going", crash(25000, t -> kmh50, jolt(10000, 60, 8.0), true, Long.MAX_VALUE).isEmpty());
        check("a big pothole (4.5 g) then an ordinary stop at a signal", crash(30000, t -> t < 10000 ? kmh50 : Math.max(0, kmh50 - (t - 10000) / 1000.0 * 3.5), jolt(10000, 80, 4.5), true, Long.MAX_VALUE).isEmpty());
        List<CrashDetector.Event> crawl = crash(25000, t -> t < 10000 ? 12 / 3.6 : 0, jolt(10000, 80, 6.0), true, Long.MAX_VALUE);
        check("a hard jolt at a 12 km/h crawl, then still, is reported but asks first", crawl.size() == 1 && crawl.get(0).confirmFirst);
        check("a jolt, then driving on after a pause", crash(30000, t -> t < 10000 ? kmh50 : (t < 14500 ? 0 : kmh50), jolt(10000, 80, 5.5), true, Long.MAX_VALUE).isEmpty());
        check("normal driving noise never alarms", crash(60000, t -> kmh50, t -> 0.05 + 0.4 * Math.abs(Math.sin(t / 130.0)), true, Long.MAX_VALUE).isEmpty());

        // ---- GPS lost ----
        Fn ignore = t -> kmh50;
        check("GPS lost: a very hard jolt then total stillness is reported", crash(25000, ignore, jolt(10000, 80, 7.5), true, 9000).size() == 1);
        check("GPS lost: a hard jolt then the phone keeps shaking is not", crash(25000, ignore, t -> t >= 10000 && t < 10080 ? 7.5 : (t > 13000 ? 0.6 : 0.05), true, 9000).isEmpty());
        check("GPS lost: a 4 g jolt is not trusted", crash(25000, ignore, jolt(10000, 80, 4.0), true, 9000).isEmpty());
        List<CrashDetector.Event> blind = crash(25000, ignore, jolt(10000, 80, 5.0), true, 9000);
        check("GPS lost: a 5 g jolt then stillness is reported but asks first", blind.size() == 1 && blind.get(0).confirmFirst);

        // ---- stationary: something hits a stopped vehicle ----
        Fn signal = t -> t < 6000 ? 40 / 3.6 : (t < 8000 ? 40 / 3.6 * (8000 - t) / 2000.0 : (t >= 13000 && t < 14000 ? 3.0 : 0));
        Fn hitAtSignal = t -> (t >= 12000 && t < 12080) ? 6.0 : 0.05;
        List<CrashDetector.Event> rear = crash(30000, signal, hitAtSignal, true, Long.MAX_VALUE);
        check("a rear-end hit while stopped at a signal is reported, asking first", rear.size() == 1 && rear.get(0).stationary && rear.get(0).confirmFirst);
        check("the same stop with a phone knocked off the dash (no shove) is not", crash(30000, t -> t < 6000 ? 40 / 3.6 : 0, hitAtSignal, true, Long.MAX_VALUE).isEmpty());
        check("a phone dropped while parked all day (no trip) is not", crash(30000, t -> 0, jolt(12000, 80, 6.0), true, Long.MAX_VALUE).isEmpty());

        // ---- lenient (experimental) ----
        {
            CrashDetector d = new CrashDetector();
            d.setLenient(true);
            CrashDetector.Event thrown = null;
            for (long t = 0; t <= 5000; t += 20) { CrashDetector.Event e = d.onAccel(t, t >= 2000 && t < 2060 ? 3.5 : 0.05); if (e != null) thrown = e; }
            check("lenient: a phone thrown and caught (3.5 g, no GPS) starts the countdown at once", thrown != null && thrown.confirmFirst && thrown.timeMs == 2000);
            CrashDetector strict = new CrashDetector();
            boolean any = false;
            for (long t = 0; t <= 5000; t += 20) any |= strict.onAccel(t, t >= 2000 && t < 2060 ? 3.5 : 0.05) != null;
            check("strict: the same toss is ignored", !any);
        }

        // ---- cooldown ----
        Fn twice = t -> t < 10000 ? kmh50 : 0;
        List<CrashDetector.Event> two = crash(60000, twice, t -> (t >= 10000 && t < 10080) || (t >= 30000 && t < 30080) ? 6.0 : 0.05, true, Long.MAX_VALUE);
        check("one crash is one alert (cooldown)", two.size() == 1);

        // ---- bumps ----
        check("a 2.4 g jolt at 40 km/h is one 'hard' bump", bumps(20000, t -> 40 / 3.6, jolt(8000, 120, 2.4)).size() == 1
                && bumps(20000, t -> 40 / 3.6, jolt(8000, 120, 2.4)).get(0).strength == 2);
        check("a 1.6 g jolt is 'rough'", bumps(20000, t -> 40 / 3.6, jolt(8000, 120, 1.6)).get(0).strength == 1);
        check("a 3.3 g jolt is 'severe'", bumps(20000, t -> 40 / 3.6, jolt(8000, 120, 3.3)).get(0).strength == 3);
        check("bumps at walking speed are ignored", bumps(20000, t -> 5 / 3.6, jolt(8000, 120, 2.4)).isEmpty());
        check("a crash-sized jolt is not a bump", bumps(20000, t -> 40 / 3.6, jolt(8000, 120, 6.0)).isEmpty());
        check("two jolts a second apart are one bump", bumps(20000, t -> 40 / 3.6, t -> (t >= 8000 && t < 8100) || (t >= 9000 && t < 9100) ? 2.0 : 0.05).size() == 1);
        check("smooth road gives nothing", bumps(30000, t -> 40 / 3.6, t -> 0.05 + 0.3 * Math.abs(Math.sin(t / 90.0))).isEmpty());

        // ---- hazard warnings ----
        HazardWarner w = new HazardWarner();
        double lat = 28.6000, lng = 77.2000;
        double northOffset = 100 / 111320.0; // ~100 m
        List<HazardWarner.Hazard> list = new ArrayList<>();
        list.add(new HazardWarner.Hazard("a", "Pothole", "High", lat + northOffset, lng));
        list.add(new HazardWarner.Hazard("behind", "Pothole", "High", lat - northOffset, lng));
        list.add(new HazardWarner.Hazard("side", "Pothole", "High", lat, lng + northOffset));
        list.add(new HazardWarner.Hazard("far", "Pothole", "High", lat + 8 * northOffset, lng));
        HazardWarner.Warning first = w.next(lat, lng, 0, 12, 0, list);
        check("warns about the pothole ~100 m ahead (9 s of road at 43 km/h)", first != null && first.hazard.key.equals("a") && first.metres == 100);
        check("does not repeat the same warning", w.next(lat, lng, 0, 12, 60000, list) == null);
        check("repeats after ten minutes", w.next(lat, lng, 0, 12, 11 * 60 * 1000, list) != null);
        check("ignores what is behind", new HazardWarner().next(lat, lng, 0, 12, 0, list.subList(1, 2)) == null);
        check("ignores what is off to the side", new HazardWarner().next(lat, lng, 0, 12, 0, list.subList(2, 3)) == null);
        check("ignores what is too far to matter", new HazardWarner().next(lat, lng, 0, 12, 0, list.subList(3, 4)) == null);
        check("says nothing when almost stopped", new HazardWarner().next(lat, lng, 0, 1, 0, list.subList(0, 1)) == null);
        check("says nothing without a heading", new HazardWarner().next(lat, lng, -1, 12, 0, list.subList(0, 1)) == null);

        System.out.println(passed + "/" + (passed + failed) + " logic checks passed");
        if (failed > 0) System.exit(1);
    }
}
