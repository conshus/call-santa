# Call Santa Hotline (Vonage Voice & Messages API)

A Node.js "Call Santa" hotline built with the **Vonage Voice API** (Google Premier Chirp 3 HD TTS + real-time ASR) and the **Vonage Messages API**. Parents call in, optionally opt in to receive a text message of their child's wishlist, and hand the phone over during holiday hold music before Santa picks up.

## How It Works

1. **Parent Opt-In:** A North Pole operator (`en-US-Chirp3-HD-Sulafat`) asks parents to press or say **1** to receive an SMS wishlist or **2** to skip the text.
2. **Handoff & Hold Music:** The operator confirms the choice and streams `static/christmas-hold.mp3` so parents have time to hand over the phone.
3. **Talk to Santa:** Santa (`en-US-Chirp3-HD-Algenib`) greets the child and listens via Vonage ASR (with one automatic retry if nothing is heard).
4. **Wishlist Delivery:** If opted in, the transcribed wishlist is sent to the caller's number via the Vonage Messages API (`v1`). Browser calls via the Web Client skip SMS opt-in unless a phone number is provided.

---

## Prerequisites

* A [Vonage API account](https://dashboard.vonage.com/sign-up) with credit for a virtual number, voice minutes, and SMS.
* **Vonage Dashboard SMS Setting:** Under **Account Settings**, set the default SMS API to **Messages API**.
* *(Optional)* A short (5–8 second) royalty-free holiday MP3 saved to `static/christmas-hold.mp3`. Set `HOLD_MUSIC_URL="none"` in `.env` to skip hold music while testing.
* **US Numbers:** Outbound SMS to US numbers requires A2P 10DLC or Toll-Free verification on your sending number.
* **Signature Secret:** Copy it from **API Settings > Signed webhooks** in the [Vonage Dashboard](https://dashboard.vonage.com/settings). The server rejects every webhook that isn't signed with it (see [Webhook Security](#webhook-security)).

---

## Option 1: GitHub Codespaces Setup (Recommended)

1. Fork this repository to your own GitHub account.
2. In your new fork, click the green **`<> Code`** button at the top right of the files list.
3. Select the **Codespaces** tab.
4. Click **Create codespace on main**.

Once the Codespace starts, `.devcontainer/devcontainer.json` automatically:

* Installs dependencies (`npm install`).
* Exposes port `3000` publicly via the GitHub CLI (`gh codespace ports visibility`).
* Launches `node setup.js`, which prompts for your **Vonage API Key**, **API Secret**, **Signature Secret**, and an **Application Name**, then creates the Vonage Application (Voice, Messages v1, and RTC, with signed webhooks), writes `private.key` and `.env`, and optionally buys and links a `VOICE` + `SMS` virtual number.
* Starts the server with `npm start` and opens the Web Client in a browser tab.

> If you need to re-run the setup wizard later, delete `.env` and run `node setup.js`.

---

## Option 2: Local Setup & Testing

Requires **Node.js 22+** and a public HTTPS tunnel (such as `ngrok` or `cloudflared`).

1. **Install dependencies and copy the env template:**
   ```bash
   npm install
   cp .env.example .env
   ```

2. **Start a public HTTPS tunnel to port 3000:**
   ```bash
   ngrok http 3000
   ```
   Copy the generated `https://...` URL into `PUBLIC_URL` in `.env`.

3. **Configure your Vonage Application:**
   Either run `PUBLIC_URL=https://your-tunnel-url node setup.js`, or create an application manually in the [Vonage Dashboard](https://dashboard.vonage.com/applications) with **Voice**, **Messages**, and **RTC** enabled, link a virtual number, save `private.key` to the project root, and fill in `.env` (including `VONAGE_SIGNATURE_SECRET`). For a manual application, turn on **Use signed webhooks** for Voice and RTC under each capability's advanced settings; Messages webhooks are always signed.

   | Capability | Webhook | Method | URL |
   |---|---|---|---|
   | **Voice** | Answer URL | `GET` | `${PUBLIC_URL}/voice/answer` |
   | **Voice** | Event URL | `POST` | `${PUBLIC_URL}/voice/event` |
   | **Messages (v1)** | Inbound URL | `POST` | `${PUBLIC_URL}/messages/inbound` |
   | **Messages (v1)** | Status URL | `POST` | `${PUBLIC_URL}/messages/status` |
   | **RTC** | Event URL | `POST` | `${PUBLIC_URL}/webhooks/rtcevent` |

4. **Start the server:**
   ```bash
   npm start
   ```

5. **Verify locally before placing a call:**
   Webhooks must carry a Vonage signature, so sign a test token with your signature secret:
   ```bash
   TOKEN=$(node -e "require('dotenv').config({ quiet: true }); console.log(require('jsonwebtoken').sign({ iss: 'Vonage' }, process.env.VONAGE_SIGNATURE_SECRET))")
   curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/voice/answer?from=14075551234"
   ```
   You should receive a JSON NCCO array containing the Google Premier `talk` prompt and `input` action. The same request without the `Authorization` header returns `503`. Call your linked Vonage virtual number to test the full flow end-to-end.

---

## Option 3: Docker

The image contains only the app code and production dependencies. Pass `.env` and `private.key` at runtime.

```bash
docker build -t call-santa .
docker run --rm -p 3000:3000 \
  -v "$PWD/.env:/app/.env:ro" \
  -v "$PWD/private.key:/app/private.key:ro" call-santa
```

`.env` is mounted rather than passed with `--env-file`, because Docker keeps the quotes around `.env` values literally.

Then expose port 3000 (`ngrok http 3000`), set `PUBLIC_URL` in `.env` to the tunnel URL, restart the container, and point the application webhooks at it as described in Option 2. Instead of mounting the key you can set `VONAGE_PRIVATE_KEY64` in `.env`.

### Configuring with environment variables only

On serverless or container platforms (Cloud Run, App Runner, Azure Container Apps, Fly.io, ...) you can skip both files and set everything as environment variables or platform secrets. Variables already set in the environment take precedence over `.env`.

| Variable | Required | Value |
|---|---|---|
| `VONAGE_APPLICATION_ID` | Yes | Your Vonage Application ID |
| `VONAGE_PRIVATE_KEY64` | Yes* | The private key, base64-encoded: `base64 < private.key \| tr -d '\n'` |
| `VONAGE_PRIVATE_KEY` | Yes* | Alternative to `VONAGE_PRIVATE_KEY64`: the PEM text itself (real or `\n`-escaped newlines) |
| `VONAGE_SIGNATURE_SECRET` | Yes | Account signature secret, used to verify signed webhooks |
| `VONAGE_PHONE_NUMBER` | For SMS | Sending number, digits only, e.g. `14075551234` |
| `PUBLIC_URL` | Recommended | The service's public HTTPS URL; otherwise derived from the request `Host` header |
| `PORT` | No | Defaults to `3000`; most platforms set it for you |

\* Set one of the two.

```bash
docker run --rm -p 3000:3000 \
  -e VONAGE_APPLICATION_ID="..." \
  -e VONAGE_PHONE_NUMBER="..." \
  -e PUBLIC_URL="https://your-service.example" \
  -e VONAGE_PRIVATE_KEY64="$(base64 < private.key | tr -d '\n')" \
  -e VONAGE_SIGNATURE_SECRET="..." \
  call-santa
```

Store the private key and signature secret in the platform's secret manager rather than as plain environment variables where possible.

---

## Customization

Override defaults in `.env` without modifying `index.js`:

| Variable | Default | Description |
|---|---|---|
| `SANTA_VOICE` | `en-US-Chirp3-HD-Algenib` | Google Chirp 3 HD voice for Santa (try `Umbriel` or `Algieba`) |
| `OPERATOR_VOICE` | `en-US-Chirp3-HD-Sulafat` | Google Chirp 3 HD voice for the parent prompt |
| `HOLD_MUSIC_URL` | `${PUBLIC_URL}/christmas-hold.mp3` | Custom MP3 URL, or `none` to disable hold music |
| `DEBUG_TRANSCRIPTS` | `false` | Set to `true` to log ASR transcripts locally while debugging |

---

## Webhook Security

Every webhook route (`/voice/*`, `/messages/*`, `/webhooks/*`) only accepts requests signed by Vonage. Vonage sends a JWT in the `Authorization: Bearer` header, signed (HS256) with your account's signature secret, and the server verifies it with `verifySignature` from `@vonage/jwt`.

* **No signature:** the server answers `503`. Vonage occasionally sends an unsigned webhook after an internal error, and a `503` makes it retry.
* **Invalid signature:** the server answers `401`.
* **Not covered:** the static pages, the hold music MP3 (Vonage fetches it like any media file, unsigned), and `/token`, which the browser Web Client pages call.

`/token` issues 1-hour Client SDK tokens that can only log in, call the answer URL and hang up. It doesn't authenticate the person asking: anyone who can reach the server can get a token for any name. Put your own login in front of it before you expose the browser pages publicly.

If calls drop as soon as they connect and the log shows `Rejected unsigned webhook`, signed webhooks are turned off for Voice (or RTC) in the application.

---

## Privacy Notes

* **No Audio Recordings:** Voice API ASR runs with `saveAudio` disabled so audio is transcribed in real time and not stored.
* **Minimal Data Retention:** Transcripts are forwarded directly to the caller's number when opted in and are not persisted to a database or logged unless `DEBUG_TRANSCRIPTS="true"`.
* **No Personal Info Prompts:** Santa's script asks only for Christmas wishes—never names, ages, or addresses.