# Sadak Saathi for Android

The Android app is a native shell (Capacitor) with the **whole web app packed inside the APK**, so it
opens instantly and understands speech with no network. A server is still needed for what cannot live
on one phone: filing the complaint with the city, complaint numbers and status for everyone, “me too”
and duplicate checks, crowd escalation across many people, and the admin desk. Only `/api` calls leave
the phone (offline complaints are queued and sent later). On top of that there is a small native layer
that fixes what a browser cannot do:

| Problem in a browser | What the Android app does |
| --- | --- |
| Android WebView has no Web Speech API, so the mic button would be dead | The mic button uses Android's system speech recogniser through the `SadakListener` plugin (on-device Hindi when the language pack is installed) |
| Listening stops when the screen is off or the tab is hidden | **Listening mode** runs as a foreground service behind a visible “listening” notification, with a Stop button |
| Nothing can tell you later “we heard about a pothole” | A gentle reminder **notification**; tapping it opens the app with the problem and the spot pre-filled and asks you to re-check the pin if you have moved |
| No reliable GPS fix for a reminder | The last known location (≤ 10 minutes old) is stored with the reminder, never the words |

Everything else (parser, duplicates, “me too”, status by number, admin, crowd escalation, offline
queue) is the existing web app and server, so one backend serves browsers, the installed PWA and Android.

## Build

Needs JDK 17 and the Android SDK (or just use the GitHub Action `.github/workflows/android.yml`,
which builds a debug APK and uploads it as an artifact; set the repository variable
`SADAK_SERVER_URL` to your deployed https server first).

```sh
npm ci
export SADAK_SERVER_URL=https://your-server.example   # where the app sends /api calls
npm run android:sync                                    # listener rules + bundle the web app + cap sync
cd android && ./gradlew assembleDebug                   # app/build/outputs/apk/debug/app-debug.apk
```

`npm run android:open` opens it in Android Studio. For a Play Store release you must add your own
signing config, a privacy policy, and complete the Play Console “foreground service: microphone”
and data-safety declarations (the consent screen text is written for this).

## How listening works

1. The person turns on **Listening mode** and reads the consent screen (what is heard, what is kept,
   that Android shows a notification, and whether audio leaves the phone).
2. `ListenService` (foreground service, type `microphone`) runs `SpeechRecognizer` in a loop
   (`EXTRA_PREFER_OFFLINE`). Each phrase goes to `TriggerMatcher`, a Java port of the web parser's
   *strict* matching, generated from the same keyword tables (`android/app/src/main/assets/listen-rules.tsv`,
   built by `scripts/gen-android-rules.js`). Chatter is ignored; the words are never stored or logged.
3. A hit needs a strong keyword and two words, with a 15-minute per-category cooldown and at most
   three per hour. It saves `{category, severity, time, last-known location}` and posts the reminder.
4. The reminder is merged into the web app (banner, “Report it / Just flag it / Later”) the next time
   the app is on screen. “Just flag it” sends an anonymous signal; crowd escalation works as in the web app.
5. The app's own microphone (mic button, Wispr Flow, spoken prompts) pauses the service while in use.

## Tests

- `npm test` includes `test/android-rules.test.js`: the generated rules are not stale, and the Java
  matcher (compiled on a plain JVM) agrees with the JavaScript parser on 160 Hindi/Hinglish/English phrases.
- The Playwright suite drives the web app against a fake Capacitor plugin (native mic, service start,
  background reminder → banner).

## Honest status

- **Not built or run on a real device in the session that wrote it** (the Android SDK could not be
  downloaded there). The Java sources were compiled against the Android 15 framework, and the matcher
  was tested; Gradle, the APK and on-device behaviour have **not** been exercised. Treat the first
  build as a first build: run it on a phone and tell us what breaks.
- Android 14+ only lets a microphone service *start* while the app is on screen, so after a reboot or
  if the system kills the service, listening resumes the next time the app is opened (no boot auto-start).
- Some phones play a short beep each time the system recogniser restarts; vendors differ. A true
  on-device wake-word engine (Porcupine) would fix this and cut battery use; it needs a Picovoice
  AccessKey and a trained keyword, and would replace the loop in `ListenService`.
- Battery: continuous recognition costs power. Offline mode helps; Porcupine would help much more.
- The server must allow the app's origin: `https://localhost` is allowed by default; add others with `CORS_ORIGINS`.
- The bundled app has no server-sent CSP; updating the web app means shipping a new APK.
- iOS is not covered.
