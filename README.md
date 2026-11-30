# Sadak Saathi

Sadak Saathi is a voice-first prototype that lets citizens report potholes, broken roads, streetlights, water leaks, and garbage in Hindi, Hinglish, or English. It uses browser speech recognition, rule-based keyword parsing, optional GPS and photos, duplicate detection, offline queuing, and a password-protected admin screen. Data is stored in a local JSON file; no database or API keys are required.

## Run with Docker

Requirements: Docker with Docker Compose.

```sh
docker compose up
```

Open **http://localhost:3000**. The app starts without a `.env` file. Complaint data persists in `./data/complaints.json` through the Docker volume.

To stop the app:

```sh
docker compose down
```

## Admin password

For local prototyping, the default password is `admin123`. Set a strong password before sharing the app:

1. Copy `.env.example` to `.env`.
2. Change `ADMIN_PASSWORD` in `.env`.
3. Run `docker compose up` again.

Alternatively, export `ADMIN_PASSWORD` in your shell before starting Compose. If the Node server is run directly without this variable, it uses `admin123` and prints a warning. The admin route is `/admin`.

## Wispr Flow partner integration

Sadak Saathi supports the official Wispr Flow Voice Interface API as an optional voice engine. The browser records audio, converts it to mono 16 kHz PCM WAV, and sends it to the Express server. The server forwards it to Wispr Flow with the API key; the key is never exposed to the browser.

1. Obtain hackathon/partner API access from the Wispr Flow developer platform.
2. Set `WISPRFLOW_API_KEY` in `.env` or the server environment.
3. Restart the app and choose **Wispr Flow** in the Home voice-engine selector.

The default **Browser speech** engine remains keyless and works without Wispr credentials. Wispr Flow REST transcription returns a final transcript rather than interim words, so the interface shows recording/conversion/transcription progress. API access is approval-based; without a key, the app automatically remains usable with browser speech and text entry.

## Speech support

- Use a recent desktop Chrome browser for the most reliable speech recognition.
- Microphone input works only on **localhost** or an **HTTPS** URL. A deployed host must provide HTTPS.
- The browser asks for microphone permission. Denying permission does not block complaints: a text box is available.
- Speech output uses the browser's built-in voices. Available Hindi/English voices depend on the operating system.
- Text entry remains usable when speech recognition is unsupported.

## Features

- Five screens: Home, Confirm, Success, Status, and Admin.
- English (`en-IN`) and Hindi (`hi-IN`) speech toggle; Hinglish is accepted in either mode.
- Optional Wispr Flow partner transcription with a secure server-side API proxy.
- Interim transcripts, one-shot recognition, and an eight-second silence timeout.
- Rule-based category, severity, and landmark extraction in `server/parser.js`.
- Optional high-accuracy GPS with a ten-second timeout; no reverse-geocoding service.
- Optional camera/photo upload, compressed in the browser to a JPEG no larger than 1 MB.
- Nearby-complaint warning for the same category within 100 meters during the last seven days.
- Complaint IDs in `SS-YYYY-NNNNNN` format and public status lookup.
- Admin status updates and notes, with private photos/coordinates excluded from public responses.
- Atomic JSON writes and an in-memory limit of 10 complaints per IP per hour.
- Offline submission queue in `localStorage`, retried on the browser's `online` event.

## Run without Docker

Node.js 20 or newer is required.

```sh
npm install
npm start
```

Open **http://localhost:3000**.

## Tests and health check

```sh
npm test
curl http://localhost:3000/api/health
```

The health endpoint returns `{"ok":true}` and is used by the Docker healthcheck. Tests use temporary data files and do not modify real complaints.

## API summary

- `GET /api/voice-config` — report whether Wispr Flow is configured.
- `POST /api/transcribe` — proxy base64 16 kHz WAV to Wispr Flow.
- `POST /api/parse` — parse a transcript.
- `POST /api/complaints` — validate and save a complaint.
- `GET /api/complaints/:id` — public complaint fields only.
- `GET /api/complaints/duplicate-check` — nearby recent complaint check.
- `GET /api/admin/complaints` — latest 200 complaints; requires `x-admin-password`.
- `PATCH /api/admin/complaints/:id` — update status/note; requires `x-admin-password`.
- `GET /api/health` — container and service health.

## Prototype limitations

Speech recognition quality depends on the browser, microphone, accent, and network service used by the browser. The keyword parser is intentionally simple and may need review for unusual phrasing. The offline queue is device/browser-specific, and this prototype has no user accounts, SMS notifications, or municipal-system integration. Do not use the default admin password for a public deployment.
