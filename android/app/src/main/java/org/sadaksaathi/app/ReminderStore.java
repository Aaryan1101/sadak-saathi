package org.sadaksaathi.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Reminders heard while the app was closed. Only interpreted facts are kept (problem type,
 * severity, the time and the GPS fix), never the words. The web app reads them when it opens.
 */
final class ReminderStore {
    private static final String PREFS = "sadak_reminders";
    private static final String KEY = "list";
    private static final long EXPIRE_MS = 24L * 60 * 60 * 1000;
    private static final int MAX = 10;

    private ReminderStore() {}

    static String isoNow(long millis) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(millis));
    }

    static synchronized JSONArray list(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONArray fresh = new JSONArray();
        try {
            JSONArray stored = new JSONArray(prefs.getString(KEY, "[]"));
            long now = System.currentTimeMillis();
            for (int i = 0; i < stored.length(); i++) {
                JSONObject item = stored.getJSONObject(i);
                if (now - item.optLong("heardAtMs", 0) < EXPIRE_MS) fresh.put(item);
            }
        } catch (JSONException ignored) {
            // A damaged list is simply treated as empty.
        }
        return fresh;
    }

    private static void write(Context context, JSONArray items) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, items.toString()).apply();
    }

    static synchronized void add(Context context, JSONObject reminder) {
        JSONArray current = list(context);
        JSONArray next = new JSONArray();
        next.put(reminder);
        for (int i = 0; i < current.length() && next.length() < MAX; i++) {
            try { next.put(current.getJSONObject(i)); } catch (JSONException ignored) { /* skip */ }
        }
        write(context, next);
    }

    static synchronized void remove(Context context, String id) {
        JSONArray current = list(context);
        JSONArray next = new JSONArray();
        for (int i = 0; i < current.length(); i++) {
            JSONObject item = current.optJSONObject(i);
            if (item != null && !id.equals(item.optString("id"))) next.put(item);
        }
        write(context, next);
    }
}
