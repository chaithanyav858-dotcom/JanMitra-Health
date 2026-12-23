# JanMitra Health: AI hospital receptionist

A voice receptionist that callers reach by dialing 471. It speaks 10 Indian languages, books, reschedules and cancels appointments, sends an SMS summary after the call, and hands emergencies to hospital staff.

**Demo with synthetic data only. Not for real medical use.** The emergency rules in `safety.js` are a starting point and must be reviewed by clinicians.

## Run it

Needs **Node.js 22.5 or newer** (the database uses Node's built-in SQLite) and a [Sarvam AI](https://www.sarvam.ai/) API key for speech and translation.

```
npm install
cp .env.example .env      # then put your SARVAM_API_KEY in .env
npm start
```

Open http://localhost:3000 in Chrome. Enter your phone number, dial **471**, press **Call**, and allow the microphone.

On Windows PowerShell, use `npm.cmd` instead of `npm` if scripts are blocked.

## The call

1. **Main menu.** Press **1** for emergency or **2** for normal conversation.
2. **Language.** After 2, the assistant asks the caller to tell their language. The caller can name it ("Kannada", "ಕನ್ನಡ") or just start talking in it; the assistant detects the language and continues in it for the rest of the call.
3. **Name and request.** The assistant asks who is calling and what they need.
4. **SMS summary** goes to the caller when the call ends.

### Booking starts with the problem, not the department

To book, the assistant first asks: "In a few words, what is the health problem?" From the answer it picks the department ("knee pain" goes to Orthopedics, "my child has fever" to Pediatrics), so callers do not need to know department names. A department or doctor the caller names still takes priority. This is only a routing hint, never a diagnosis or medical advice.

The complaint is saved with the appointment in English, whatever language the patient spoke.

### Easy for elderly callers and anyone who cannot read

- **Repeat at any time.** Say "repeat", "what?", "say again", "ಮತ್ತೆ ಹೇಳಿ" or "phir se", or press **0**. The AI says its last sentence again. Asking to repeat never counts as a misunderstanding.
- **Slower speech.** The AI speaks at 90% speed with a natural pitch. Open the page with `?speed=1` for normal speed.
- **More time to answer.** The caller has 15 seconds to start answering, can pause for 1.5 seconds mid-sentence, and can talk for up to 30 seconds.
- **Confirmation before acting.** Bookings and cancellations are read back first: "Shall I confirm Dr. Anita Rao on Monday at 10 AM for Ramesh? Please say yes or no."
- **Large, clear screen.** Big keys and buttons, large text and strong contrast. Everything also works by voice alone, with nothing to read.

### Emergencies get through at any moment

An emergency never waits for a menu or a prompt to finish.

- **Talk over the AI.** The microphone stays open for the whole call. If the caller starts talking while the AI is speaking, the AI stops and listens.
- **Say it, in any language, at any step:** "I have chest pain", "ಎದೆ ನೋವು", "emergency", "ambulance", "bachao". Every sentence is checked for warning signs, from the first second to the end of the call.
- **Press a key:** **1** at the main menu, or **#** at any moment.
- **Silence is never ignored.** Two silent or unclear answers at the main menu, or three silences in a row during the call, connect the caller to staff. Someone who cannot speak may be the one most in danger.

The call goes straight to staff, with no name or questions first. Staff get an SMS with the caller's number, and the caller is told to stay on the line and to call 112 if a life is in danger. If the caller was already talking in a language, that message is in their language; otherwise it plays in English, Kannada and Hindi.

### Live location in an emergency

When an emergency is detected, the call page asks the caller to allow location access. If they allow it:

- The position is sent to the hospital every few seconds, and keeps going after the call ends, until staff mark the emergency handled or 30 minutes pass.
- The **supervisor page** shows a live map with the caller's position, how accurate it is, when it last updated, and a **Directions** button.
- The **staff alert SMS** contains a private tracking link that opens the same live map on a staff member's phone. Each emergency gets its own link with a secret code.

The AI also asks the caller for a nearby landmark, and sends the answer to staff by SMS. This works even when location sharing is off, or on a basic phone.

Browsers only share location on `https` pages or on `localhost`. To test on a phone, expose the server with ngrok and set `PUBLIC_URL` in `.env` to the ngrok address, so the staff link opens on phones too.

Talking over the AI works best with headphones or a phone held to the ear. With loud laptop speakers, the AI's own voice can occasionally interrupt it.

## Staff side

- **Doctor's list:** http://localhost:3000/doctor.html shows upcoming appointments with the time, patient, new or returning, the language they spoke, and their complaint in English. Filter by doctor.
- **Supervisor page:** http://localhost:3000/supervisor.html shows live calls, escalations and the audit log. Click a call to follow its conversation live, in English. A new HIGH emergency sounds an alarm (3 double beeps). Click **Turn on the alarm sound** once when you open the page: browsers only allow sound after a click.
- **Staff alerts:** set `STAFF_PHONE` in `.env` (comma-separated numbers) to get an SMS for every escalation.
- **Reminders:** appointment reminders and follow-ups are sent automatically. On the demo page, "run reminder check now" sends them immediately.

## Settings (`.env`)

| Setting | What it does |
|---|---|
| `SARVAM_API_KEY` | Required. Speech-to-text, translation and voice. |
| `SMS_PROVIDER` | `console` (default, prints SMS in the terminal), `twilio`, `whatsapp`, `android` or `fast2sms`. Fill in that provider's keys. |
| `SMS_ENGLISH_ONLY` | Set to `1` if your SMS gateway garbles regional-language text. |
| `STAFF_PHONE` | Numbers that receive escalation alerts. |
| `PUBLIC_URL` | The server's public `https` address (for example your ngrok URL). Used in the live-location link sent to staff. |
| `PORT` | Defaults to 3000. |

Never commit `.env`: it holds your keys.

## Tests

```
npm test
```

Checks the emergency red-flag rules against sample phrases in English, Hindi and Kannada, and that an emergency gets through at every step of the call without normal requests alarming staff.

## Files

| File | Purpose |
|---|---|
| `server.js` | Web server, main menu, language detection, speech, translation, SMS |
| `flow.js` | Conversation steps: identify, book, reschedule, cancel, escalate |
| `safety.js` | Emergency red-flag rules |
| `hospital.js` | Synthetic doctors and appointment slots |
| `db.js` | SQLite storage for calls, appointments and escalations |
| `public/` | Caller phone page, supervisor page and the staff live-location page (`track.html`) |
