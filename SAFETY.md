# Safe ride: design and honest limits

Sadak Saathi started as a complaint app. Safe ride gives a driver or rider a reason to keep it installed: it
can alert family after a suspected crash, it warns about hazards ahead, and it keeps a trip log usable as evidence.

## What it does

| Feature | Where it runs | Status |
|---|---|---|
| Emergency contacts (max 3), stored on the phone | web + app | tested |
| Manual SOS with a short cancel window | web + app | tested (browser E2E, API tests) |
| Test crash (clearly labelled, never sent to anyone) | web + app | tested |
| Crash detection (`CrashDetector`) | Android app only | simulated drives only, **not validated on real crashes** |
| Rough-road sensing (`BumpDetector`) → crowd "road roughness" signals | Android app only | simulated only |
| Spoken warning about a hazard ahead (`HazardWarner`) | Android app only | simulated only |
| Live tracking page for family (`/track/<token>`) | server | tested |
| Trip log (bumps, warnings, alerts), shareable | phone only | tested |

## Rules the app never breaks

* It **never calls 112 by itself**. The alert page shows a 112 button the person presses.
* Every automatic alert has a countdown (30 s crash, 5 s SOS, 12 s test) with an alarm, vibration, a big
  "I am OK" button and a notification action. Voice cancel is best effort; the alarm can drown recognition.
  A bystander's word ("ruko", "koi baat nahi") cannot cancel an alert, only a clear "main theek hoon".
* A test alert is never dispatched.
* Sensed roughness only warns. It never files a complaint and never escalates one, because a speed breaker feels like a pothole.

## Crash detection

All must hold: speed ≥ 20 km/h before the jolt, a jolt ≥ 4 g, speed collapses to ≤ max(3 m/s, 40 % of the prior speed)
within 2.5 s and stays low until 6 s. If GPS is lost, a jolt ≥ 6 g followed by stillness counts. 90 s cooldown.
`scripts/test-android-logic.sh` runs 31 simulated drives (crash reported once; pothole, hard braking, a dropped phone, a big
pothole then a normal stop, crawling, etc. do not alarm). **These thresholds are engineering judgement, not measured on real
crashes.** Test on a bike and in a car (with a phone on a mount, in a pocket, in a bag) before relying on it.

## Delivering the alert

The repo owns no SMS provider. The server sends a signed webhook to `ALERT_WEBHOOK_URL`:

```
POST <ALERT_WEBHOOK_URL>
X-SadakSaathi-Signature: sha256=<hex HMAC-SHA256 of the raw body, key ALERT_WEBHOOK_SECRET>
{ "event": "alert.created" | "alert.safe", "alertId": "SOS-XXXXXXXX", "kind": "sos"|"crash",
  "message": "<Hindi + English text>", "trackUrl": "https://…/track/…",
  "contacts": [{ "name": "...", "phone": "+91…" }],
  "location": { "lat": 0, "lng": 0, "accuracyMeters": 12 } | null, "language": "hi-IN", "createdAt": "…" }
```

Retries up to 4 times (0 s, 3 s, 15 s, 60 s). If the URL is not configured the API answers `dispatch: "not_configured"` and the
phone offers a pre-filled SMS the person sends with one tap. Write a small relay for Twilio/MSG91/WhatsApp; budget for SMS cost
and sender registration (DLT) in India.

## Privacy

Contacts' phone numbers are kept on the phone and sent to the server only for an alert; the server masks them when the alert is
resolved and purges them after 7 days. The family link carries a random token, expires after 48 h and shows no phone numbers.
Location is sent only during an active alert (and bump coordinates, anonymously, in ride mode). This is personal data under the
DPDP Act: get a legal review, add a consent screen and a retention policy before a public launch.

## Android specifics

* `DriveService` is a foreground service (location). Android 14+ only lets an app start it while it is on screen, so the rider
  turns ride mode on before setting off. Battery optimisation settings on some phones can still kill it.
* Android Auto exposes no airbag or crash signal to apps and has no category for civic reporting, so ride mode uses the phone's own sensors.
* Pixel's built-in Car Crash Detection is separate and works alongside this.

## Not done

* Never run on a real device or built into an APK in this environment (no Android SDK was reachable): Java was compiled against the Android 15 framework jar and run in JVM simulations.
* Porcupine hot-word is not integrated: it needs your Picovoice AccessKey and trained `.ppn` files.
