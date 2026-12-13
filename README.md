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

1. **Language menu.** Press a number (1 English, 2 Kannada, 3 Hindi, 4 Tamil, 5 Telugu, 6 Malayalam, 7 Marathi, 8 Bengali, 9 Gujarati, 0 Punjabi) or say the language.
2. **Name and request.** The assistant asks who is calling and what they need.
3. **SMS summary** goes to the caller when the call ends.

### Emergencies skip the menu

At the language menu the caller can:

- press **#**, or
- just say what is wrong, in any language: "I have chest pain", "ಎದೆ ನೋವು", "emergency", "ambulance", "bachao".

The call goes straight to staff as HIGH urgency: no language choice, name or questions first. Staff get an SMS with the caller's number, and the caller is told to stay on the line and to call 112 if a life is in danger.

Later in the call, the same red-flag check runs on every sentence the caller says.

## Staff side

- **Supervisor page:** http://localhost:3000/supervisor.html shows live calls, escalations and the audit log.
- **Staff alerts:** set `STAFF_PHONE` in `.env` (comma-separated numbers) to get an SMS for every escalation.
- **Reminders:** appointment reminders and follow-ups are sent automatically. On the demo page, "run reminder check now" sends them immediately.

## Settings (`.env`)

| Setting | What it does |
|---|---|
| `SARVAM_API_KEY` | Required. Speech-to-text, translation and voice. |
| `SMS_PROVIDER` | `console` (default, prints SMS in the terminal), `twilio`, `whatsapp`, `android` or `fast2sms`. Fill in that provider's keys. |
| `SMS_ENGLISH_ONLY` | Set to `1` if your SMS gateway garbles regional-language text. |
| `STAFF_PHONE` | Numbers that receive escalation alerts. |
| `PORT` | Defaults to 3000. |

Never commit `.env`: it holds your keys.

## Tests

```
npm test
```

Checks the emergency red-flag rules against sample phrases in English, Hindi and Kannada.

## Files

| File | Purpose |
|---|---|
| `server.js` | Web server, language menu, speech, translation, SMS |
| `flow.js` | Conversation steps: identify, book, reschedule, cancel, escalate |
| `safety.js` | Emergency red-flag rules |
| `hospital.js` | Synthetic doctors and appointment slots |
| `db.js` | SQLite storage for calls, appointments and escalations |
| `public/` | Caller phone page and supervisor page |
