# Sadak Saathi — report any civic problem by speaking

Tap one button and say, in Hindi, Hinglish or English (plus eight more Indian languages in beta):

> “Main Sector 12 ke paas gaddha hai, bahut bada hai, bike wale gir rahe hain.”

Roads are where it started, but it is not a pothole app: fifteen civic categories (roads, streetlights, water supply and leakage, garbage, drains/manholes, footpath encroachment, traffic signals, electrical hazards, public toilets, stray animals, trees/parks, pollution/noise, and **Other**) each route to the right department. Nobody is refused for not saying a particular word: an unrecognised problem gets one question, and “Other” is always an answer.

The app understands the problem, severity and place, asks **at most one follow-up question** (by voice) only if something is missing, files the complaint, reads out a complaint number, and lets the citizen check progress later — by speaking the number.

## The loop that matters: filing → fixing → verifying

Easier filing is useless if roads stay broken, so the product is built around *closing the loop*:

| Step | What it does |
| --- | --- |
| Voice report | Speech → category, severity, landmark (shared rule-based parser, runs on the phone, works offline) |
| Duplicate → “me too” | Open complaints within 100 m (any age) are offered for support instead of re-filing; supporters raise priority |
| Department routing | Each complaint is assigned to the responsible department inside the Sadak Saathi admin desk. **It is not connected to MCD or any city system** (see “Municipal integration”) |
| Priority queue + targets | Admin queue ranks by severity × supporters × age; repair targets (Urgent 2 d, High 5 d, Normal 10 d, Low 15 d) flag overdue work |
| Citizen verification | When a complaint is marked **Resolved**, citizens can say “yes fixed” / “still broken”. The reporter's “still broken” reopens it at once; three strangers also reopen it |
| Public accountability | `/impact` shows live aggregates: median days to fix, % within target, open > 14 days, % of “resolved” that citizens confirm, reopen count |

## Features

**Citizen app (`/`, installable PWA, works offline)**
- Voice-first flow: mic → transcript → follow-up (only if needed) → confirm → complaint number. After each spoken prompt the app listens for the answer; “haan / bhej do / yes” submits, by voice.
- Languages for speech input: Hindi/Hinglish, English, and beta Marathi, Gujarati, Punjabi, Bengali, Tamil, Telugu, Kannada, Malayalam. UI in English and Hindi; prompts are spoken in Devanagari so Hindi voices read them properly. When the parser cannot tell the problem type (e.g. in beta languages), one tap on a picture solves it.
- Negation-aware severity (“koi accident nahi hua” does not escalate), spelling-variant tolerant Hinglish (gaddha/gadha/gadhha/khadda…), Devanagari stems.
- GPS pin with accuracy, landmark by voice or text; either one is enough, neither is refused.
- One-tap optional photo (compressed to ≤ 1 MB JPEG), optional phone number so the crew can call (admin-only).
- Offline queue: complaints made with no signal are saved and sent automatically; “My complaints” remembers every number on the phone.
- Typed fallback everywhere; mute toggle for voice guidance; WhatsApp share of the number.
- **Wispr Flow** is the default speech engine whenever `WISPRFLOW_API_KEY` is set on the server (proxied, so the key never reaches the browser); the person can switch to the browser engine. It is request-per-recording, so it powers the mic button, not always-on listening. It has only been tested against a mock here, not a live key.
- **Map**: the confirm screen shows a draggable pin. GPS auto-places it; tap or drag to correct it. Admins get a **Map** tab of open complaints and crowd hotspots. Tiles are OpenStreetMap by default (pilot use); set `MAP_TILE_URL` for production.
- **Listening mode (beta, off by default, explicit consent)**: while the app is open and visible, it listens for strong problem words (“gaddha”, “manhole khula”, “awara kutte”…), then shows a gentle reminder: “We heard about a Pothole problem near …. Report it / Just flag it / Later”. Nothing said is stored: only the problem type, GPS spot and time stay on the phone for 24 h. Because people move on, a reminder opens the confirm screen with the original spot pinned and, if they are >100 m away now, asks them to check it on the map.
- **Crowd escalation**: when ≥ `CROWD_THRESHOLD` (default 3) different people report, support (“me too”) or flag the same kind of problem within ~100 m in 7 days, open Low/Normal complaints are automatically raised to High (recorded in the history as the system), and spots with no complaint yet appear as hotspots for admins.

**Status (`/status`)**: say/type the full number or just the last six digits (“zero zero four two one seven”, Hindi digit words, Devanagari numerals); timeline, department, city reference, target date, supporters, “me too”, and the “is it really fixed?” check.

**Admin (`/admin`)**: login with short-lived token, priority/overdue/search filters, status + department + public note (a rejection requires a reason), map pin link, private photos, CSV export for the ward office (formula-injection safe), and **Insights**: repair stats and a voice funnel by language and engine (started → heard → confirm → filed, typed-fallback and follow-up rates, median time to file).

**Android app**: `android/` is a Capacitor shell with the web app packed inside (works offline) and a native listening service, native Hindi speech for the mic button, and reminder notifications. See [ANDROID.md](ANDROID.md). The APK is built by GitHub Actions (`apk-latest` release); the sensor features have not yet been validated on a real vehicle.

## Run

```sh
docker compose up        # http://localhost:3000
# or
npm install && npm start # Node 22.13+
```

Demo data for judges (clearly flagged `demo`): `npm run seed` (use `-- --force` if data exists).

Admin password: default `admin123` for local use only (the dashboard shows a red warning, and the server refuses it when `NODE_ENV=production`). Set `ADMIN_PASSWORD` — copy `.env.example` to `.env`.

Microphone and GPS need **localhost or HTTPS**. Chrome's built-in speech recognition needs internet; with no signal the app offers typing and queues the complaint.

## Municipal integration

**Not connected.** Sadak Saathi has no integration with MCD or any other municipal system, and we found no public complaint API to connect to. Complaints are held in the Sadak Saathi admin desk, and the app says so (“Received by the Sadak Saathi desk”). Today the way to pass them on is the admin CSV export.

For a city that does offer an endpoint, the server has an **optional, untested-against-a-real-city webhook adapter**; it is off unless configured:

- Set `MUNICIPAL_WEBHOOK_URL` (+ `MUNICIPAL_WEBHOOK_SECRET`). Each new complaint is POSTed as JSON (`complaintId, category, severity, department, description, landmark, location{lat,lng,accuracyMeters,mapUrl}, supporters, reportedAt, statusUrl`) with header `X-SadakSaathi-Signature: sha256=<hmac of body>`. Respond `200` with optional `{"reference":"PWD/2026/778"}`.
- Failures retry with backoff (up to 8 attempts); the admin can resend.
- The city pushes progress to `POST /api/municipal/callback` with `{complaintId, status, note, reference}` signed the same way (`pending|in review|assigned|in progress|resolved|rejected`).
- No endpoint? Use the admin CSV export for the ward office.

## API

Public: `GET /api/health`, `GET /api/voice-config`, `POST /api/transcribe`, `POST /api/parse`, `POST /api/events` (anonymous funnel), `GET /api/complaints/duplicate-check`, `POST /api/complaints`, `GET /api/complaints/:ref` (full id or 6 digits), `POST /api/complaints/:ref/support`, `POST /api/complaints/:ref/verify`, `GET /api/stats/public`, `POST /api/municipal/callback` (signed).
Admin (`Authorization: Bearer` from `POST /api/admin/login`): `GET/PATCH /api/admin/complaints[/:id]`, `GET /api/admin/complaints/:id/photo`, `POST /api/admin/complaints/:id/resync`, `GET /api/admin/metrics`, `GET /api/admin/export.csv`.

## Privacy and security

Voice is converted to text and never stored; funnel events carry only step names and timings. Coordinates, phone numbers and photos are admin-only; the public lookup shows no location. Photos are validated JPEGs stored as files. Strict CSP, login rate limiting, per-action rate limits tuned for carrier-NAT networks (`TRUST_PROXY` behind a proxy).

## Tests

`npm test` — 112 tests, including a Hindi/Hinglish regression corpus and the crowd-spoofing guard: parser (languages, negation, landmarks), spoken numbers and yes/no, and the API (validation, duplicates, support, verification/reopen, auth, webhook adapter with signatures and retries (tested against a fake receiver only), metrics, CSV, store migration, SOS/crash alerts, sensed potholes).

## Honest limits

- Speech quality depends on the browser engine and accent; the funnel table exists to find where it fails. Beta languages have thinner keyword coverage (a category tap covers the gap).
- Repair targets are product defaults, not a city's charter; change `SLA_DAYS` in `server/domain.js`.
- Storage is a single SQLite file (Node's built-in `node:sqlite`, Node 22+). On a host without a persistent disk (e.g. Render's free plan) the file is lost on restart. Rate-limit buckets and vote de-duplication are in memory.
- **Porcupine is not integrated.** True always-on wake-word detection on device needs a Picovoice AccessKey and a trained keyword file; the built-in listening mode instead uses the browser recogniser, which in Chrome sends audio to Google's speech service (the consent screen says so). Supplying a key and `.ppn` would let the detector in `public/js/ambient.js` be swapped for Porcupine.
- In a browser, listening stops while the page is hidden or the screen is off (no Web Push yet). The Android app removes this limit with a foreground service; see ANDROID.md.
- Crowd escalation counts only people who tapped Report / Me too / Just flag, never overheard speech. Device ids are free to make, so one network counts as at most two people (hashed, so no raw IPs are kept); a determined attacker with many networks could still fake a crowd. Admins see the “raised automatically” note in the history and can lower it.
- No SMS/push updates yet; citizens check by number or via “My complaints”.
- The app cannot make a city repair roads. It makes the gap visible and measurable.

## Safe ride

Crash detection with an “Are you okay?” check, automatic SMS to saved contacts, SOS, automatic pothole detection, hazard warnings and a trip log — see [SAFETY.md](SAFETY.md) for design, limits and the alert webhook (`ALERT_WEBHOOK_URL`, `ALERT_WEBHOOK_SECRET`).
