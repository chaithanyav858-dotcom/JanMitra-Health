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

On Windows, see **Windows setup** below.

## The call

1. **Main menu.** Press **1** for emergency or **2** for normal conversation.
2. **Language.** After 2, the assistant asks the caller to tell their language. The caller can name it ("Kannada", "ಕನ್ನಡ") or just start talking in it; the assistant detects the language and continues in it for the rest of the call.
3. **Name and request.** The assistant asks who is calling and what they need.
4. **SMS summary** goes to the caller when the call ends.

### Booking starts with the problem, not the department

To book, the assistant first asks: "In a few words, what is the health problem?" From the answer it picks the department ("knee pain" goes to Orthopedics, "my child has fever" to Pediatrics), so callers do not need to know department names. A department or doctor the caller names still takes priority. This is only a routing hint, never a diagnosis or medical advice.

The complaint is saved with the appointment in English, whatever language the patient spoke.

### Hospital information: fees, Ayushman Bharat, how to reach us

Callers can ask, in any language, the questions poorer and first-time patients worry about most: "Is it free with my Ayushman card?", "How much is the doctor's fee?", "What documents should I bring?", "Where is the hospital, which bus?", and about hospital hours, the pharmacy, the lab, wheelchairs and parking. They can ask before giving their name, too.

The AI reads the answer from a fixed list the hospital writes, so it never makes up fees, schemes or addresses. Edit `INFO` in `hospital.js`. The current text is **demo data**. Safety checks still run first: "chest pain, how much is the fee?" goes straight to staff.

### Booking for a parent or child (caregiver booking)

Many elderly patients never call themselves: their children do. When the caller says "for my mother", "my father has back pain" or "my son has a cough" (in any language), the assistant:

1. asks for the patient's name and age, and books the appointment in the **patient's** name. A patient under 14 goes to Pediatrics;
2. for an adult patient, asks whether they have their own mobile phone. If so, **both** phones get the reminder SMS. The caller still gets the reminder call;
3. saves the caller as the patient's family contact, so if the patient ever calls with an emergency, the caller is told;
4. lets the patient's own number find the booking too, so the parent can call to reschedule or cancel.

The doctor's list shows the patient's age and "Booked by Ravi, for their mother".

### Easy for elderly callers and anyone who cannot read

- **Repeat at any time.** Say "repeat", "what?", "say again", "ಮತ್ತೆ ಹೇಳಿ" or "phir se", or press **0**. The AI says its last sentence again. Asking to repeat never counts as a misunderstanding.
- **Speech speed.** The AI speaks at normal speed. Open the page with `?speed=0.9` to slow it down (natural pitch is kept), or `?speed=1.15` to speed it up.
- **More time to answer.** The caller has 15 seconds to start answering, can pause for about 1 second mid-sentence (open the page with `?pause=1500` for slower speakers), and can talk for up to 30 seconds.
- **Confirmation before acting.** Bookings and cancellations are read back first: "Shall I confirm Dr. Anita Rao on Monday at 10 AM for Ramesh? Please say yes or no."
- **Large, clear screen.** Big keys and buttons, large text and strong contrast. Everything also works by voice alone, with nothing to read.

### Emergencies get through at any moment

An emergency never waits for a menu or a prompt to finish.

- **Talk over the AI.** The microphone stays open for the whole call. If the caller starts talking while the AI is speaking, the AI stops and listens.
- **Say it, in any language, at any step:** "I have chest pain", "ಎದೆ ನೋವು", "emergency", "ambulance", "bachao". Every sentence is checked for warning signs, from the first second to the end of the call.
- **Press a key:** **1** at the main menu, or **#** at any moment.
- **Silence is never ignored.** Two silent or unclear answers at the main menu, or three silences in a row during the call, connect the caller to staff. Someone who cannot speak may be the one most in danger.

The call goes straight to staff, with no name or questions first. Staff get an SMS with the caller's number, and the caller is told to stay on the line and to call 112 if a life is in danger. If the caller was already talking in a language, that message is in their language; otherwise it plays in English, Kannada and Hindi.

### Family alert in an emergency

A family member is told the moment an emergency happens, so an elderly person living alone is never alone in it.

- **Adding the number:** type it in the optional "Family member's phone" box on the call page, or, as a new patient, say it when the assistant asks ("nine eight double four…" works). The assistant reads it back to confirm, and you can say "no" to skip. The number is saved against your own phone number, so later calls remember it.
- **In an emergency** the family gets an SMS in the caller's language: who called, what is wrong, that hospital staff are responding, the live-location link and the caller's number. When the caller says a landmark, the family gets that too. Links and phone numbers are never translated, so they always work.
- The supervisor page shows "Family informed by SMS" on the emergency.

### Live location in an emergency

When an emergency is detected, the call page asks the caller to allow location access. If they allow it:

- The position is sent to the hospital every few seconds, and keeps going after the call ends, until staff mark the emergency handled or 30 minutes pass.
- The **supervisor page** shows a live map with the caller's position, how accurate it is, when it last updated, and a **Directions** button.
- The **staff alert SMS** contains a private tracking link that opens the same live map on a staff member's phone. Each emergency gets its own link with a secret code.

The AI also asks the caller for a nearby landmark, and sends the answer to staff by SMS. This works even when location sharing is off, or on a basic phone.

Browsers only share location on `https` pages or on `localhost`. To test on a phone, expose the server with ngrok and set `PUBLIC_URL` in `.env` to the ngrok address, so the staff link opens on phones too.

Talking over the AI works best with headphones or a phone held to the ear. With loud laptop speakers, the AI's own voice can occasionally interrupt it.

### Understands natural sentences (LLM helper)

The rules in `flow.js` answer first. Only when they do not understand a sentence, or it has health words, Sarvam `sarvam-105b` fills in a small form (intent, doctor, date, time, problem). Every field is checked against `hospital.js`, then turned into a plain sentence the rules handle again. So the LLM never talks to the caller and never invents doctors, fees or slots. It may only *raise* an alarm, never cancel one. If it is slow (over 1.5 s) or down, the call carries on with the rules. Turn it off with `LLM_UNDERSTANDING=off`.

### LLM emergency check
The keyword rules in `safety.js` run first and alert staff at once. Behind them, `triage.js` asks Sarvam `sarvam-105b` one question about every real sentence, using the last few lines of the call: could someone's life be in danger right now? It catches wording no list can cover, such as "she is just staring and drooling".
- **It can only raise an alert.** It never cancels one, never talks to the caller and never diagnoses. If it is sure, staff are alerted. If it is unsure, the caller is asked one question, and anything but a clear no alerts staff.
- **No extra waiting on ordinary turns:** it runs beside the reply. If it finds an emergency late, staff are alerted and the caller is told straight away. Turns about health wait up to 1.5 seconds for it.
- **If it fails or is slow,** the rules and the # emergency key still work. `LLM_UNDERSTANDING=off` turns it off.
- **Privacy:** the caller's name and phone numbers are removed first. "Yes", numbers, dates and simple names are not sent.
- **Asked for a person, then an emergency:** the waiting MEDIUM alert becomes HIGH and all staff are alerted again.
- **Measured** with `npm run evaluate-ai` (real API, made-up sentences, typed in English, not reviewed by a clinician). On sentences written after the instructions were finished, the first run caught 15 of 16 hidden emergencies (the rules alone: 1 of 16) with 0 false alarms in 16.

### Natural booking

"Book Dr. Anita Rao on Monday at 11 for fever" goes straight to the read-back. Callers can say "anything after 12?", "the earliest", "no, make it Tuesday" or "the first one". A taken time gets the nearest free times. A full day gets the nearest free day or another doctor in the same department. One patient can never hold two bookings at the same time.

### Safe escalation

Emergencies go to the staff list in `STAFF_CONTACTS`: HIGH urgency alerts everyone at once, MEDIUM goes one person at a time. Reminders repeat every `ESC_STEP_SECONDS` until someone taps **Accept** in the SMS link, or on the supervisor page. Only one person can accept. The caller is told honestly what is happening: "staff have been alerted", and later, who accepted.

### Privacy

- The supervisor, doctor, impact, rebooking and evaluation pages need a staff login (`STAFF_PASSWORD`). If it is not set, they stay locked.
- On the web page, showing, moving or cancelling an existing booking needs a 4-digit SMS code. New bookings and emergencies never wait for a code.
- Tracking and accept links expire. Session IDs are random.
- Every caller hears that this is an AI and that the conversation is saved.
- **"Delete my data".** A caller can say this at any time. After the SMS code and a clear yes, their name, number, calls, messages and health details are deleted, and upcoming appointments are cancelled. An emergency that staff are still handling is deleted after they close it.
- **Automatic deletion.** After `KEEP_CALL_DAYS` (default 30) the words, names and full numbers of old calls, messages and alerts are deleted. Appointments stay, because they are the hospital's record.
- **Clean terminal.** Phone numbers and callers' words are hidden. With `SMS_PROVIDER=console` the text of each SMS is still shown, because the terminal stands in for the phone.
- **Staff see only what they need.** The staff page gets the last 4 digits of a number. Opening a location link needs a login and is written in the log.
- **Not done yet:** the database file is not encrypted, and speech and text are sent to Sarvam to be understood, translated and voiced.

### Real phone calls (Twilio)

The same conversation runs on a real phone number: the prompt plays, the caller's answer is recorded and turned into text, then the reply plays. Keys work the same: **1** emergency, **2** normal conversation, **0** repeat, **#** emergency at any time.

In an emergency, staff in `STAFF_CONTACTS` are phoned in order. Each hears a short summary and is connected only after pressing **1**. If nobody accepts, the call goes back to the caller with an honest message.

- Every Twilio request's signature is checked.
- Voice links expire after 10 minutes.
- Recordings are deleted from Twilio right after they are downloaded.
- Logged-in staff can press **📞 Call me** on the supervisor page to get a call.
- Phone calls show live on the supervisor page.

### Doctor unavailable and smart waitlist

Staff open http://localhost:3000/rebook.html, pick a doctor and a date, check the list of affected patients and confirm. That day is blocked for new bookings. Every affected patient is called in their language and offered a slot that is held for them: another doctor of the same department that day, or the nearest free day. The appointment moves only after a yes. A no, no answer or no free slot puts the patient on the staff follow-up list. Progress updates live.

Waitlist: when a booked slot is cancelled or moved, it is held for the next matching patient for 10 minutes and they are called. If they do not take it in time, it goes to the next one. Slot holds and a database rule (one booking per doctor, date and time) mean a slot is never booked twice.

### Live location by SMS

In an emergency the caller's page asks to share its location. Family and staff get a Google Maps link by SMS at once, and a new link each time the caller moves more than about 150 m (at most once a minute, 10 SMS per emergency). This works without a public server address. With `PUBLIC_URL` set (ngrok or a deployed server), the first SMS also has a live map page that updates every few seconds.

### Ambulance agency (demo)

With `AMBULANCE_DEMO=1` and `AMBULANCE_PASSWORD` set, every HIGH emergency also goes to `/ambulance.html`, the screen of a made-up ambulance agency, at the same moment as to staff. **No real ambulance service is contacted.**

- The agency sees the problem, the live location, any landmark, the language and the call-back number. It does not see the transcript, bookings or other calls. The number and place are hidden again when the request is over.
- It has its own login, separate from hospital staff.
- **Send nearest ambulance**: the caller hears it in their own language with an estimated time, and staff see it on the supervisor page. The demo ambulance then moves on the map by itself, faster than a real one.
- **Cannot send**, or no answer for a minute: staff are told to call 108 or 112. After **Cannot send** the caller is also told to call 112.
- Staff can cancel an ambulance, or ask for one in any other escalation. Self-harm calls are left to staff to decide.

### Staff takeover

On the supervisor page, click a live call, then **🎧 Take over this call**. The AI stops answering.

- Type in English and press Enter, or click **🎤 Speak**, talk, then click again to send.
- The caller hears your words in their own language, in the same voice, about 2 seconds later.
- Their replies appear in the conversation in English.
- Emergency words are still checked: an emergency is recorded at once and marked as accepted by you.
- **Hand back to AI** returns the call to the assistant.

It works on the browser call page and on real phone calls. Only the staff member who took over can speak on that call.

### Payment: now by UPI, or at the hospital
At the end of a call that made a booking, the AI asks once: pay now by UPI (say yes or press 1) or at the hospital (say no or press 2). It is never asked in an emergency, and the booking never depends on it. No answer means "at the hospital". With an Ayushman or BPL card the caller is told it is free.
- **Pay now** sends an SMS with the amount, the hospital's UPI ID, a link to `pay.html` (UPI app button and QR code; the link needs `PUBLIC_URL`) and `*99#` for keypad phones. `UPI_123PAY_NUMBER` adds a UPI 123PAY number.
- **The page** (in the caller's language, with a Listen button) shows the bill and four choices: UPI app, QR code, keypad phone, or at the hospital. It updates by itself and ends with a receipt, which is also sent by SMS. In demo mode the QR code opens a "Demo UPI app" screen on the phone that scans it.
- **There is no payment gateway**, so the app cannot see whether money arrived. "I have paid" is only a claim: staff check the UPI account and press **Mark paid** on the doctor's list.
- **Settings:** `UPI_ID` and `UPI_NAME` for real payments, or `PAYMENT_DEMO=1` for the same steps marked as a demo, with no real money. With neither set, the question is not asked.

### Choosing a time
The AI says the free hours as a range, then three times: "Dr. Anita Rao is available from 9 AM to 1 PM. You can come at 9 AM, or 9:30 AM, or 10 AM. Which time suits you?" The caller says any time or range ("11", "morning", "2 to 4"), or "more" for other times. At the read-back, 1 means yes and 2 means no.
Machine translation can change a time, so `say-check.js` checks that every clock time survives the translation. If not, another wording is tried, and as a last resort that sentence stays in English.

## Staff side

Log in at http://localhost:3000/login.html with `STAFF_PASSWORD`.

- **Supervisor:** `/supervisor.html` shows live calls (web and 📞 phone), escalations with **Accept** and **Resolved**, the audit log and the SMS log. Click a call to follow it live in English. A new HIGH emergency sounds an alarm: click **Turn on the alarm sound** once, because browsers only allow sound after a click.
- **Doctor's list:** `/doctor.html` lists upcoming appointments with the complaint in English.
- **Impact:** `/impact.html` shows live totals counted from the database.
- **Doctor unavailable and waitlist:** `/rebook.html`.
- **Evaluation:** `/evaluate.html` shows the results of the last `npm run evaluate`.

## Settings (`.env`)

Copy `.env.example` to `.env` and fill in what you need. Never commit `.env`: it holds your keys.

| Setting | What it does |
|---|---|
| `SARVAM_API_KEY` | Required. Speech-to-text, translation, voice and the LLM helper. |
| `STAFF_PASSWORD` | Staff login. Without it, staff pages stay locked. |
| `STAFF_CONTACTS` | `Asha:9800000001,Ravi:9800000002`. The order in which staff are alerted (SMS and phone). `STAFF_PHONE` still works as a simple list. |
| `ESC_STEP_SECONDS`, `ESC_MAX_ROUNDS` | Time between staff reminders (default 60 s), and how many rounds (default 5). Emergencies older than `ESC_MAX_AGE_MINUTES` (default 30) stop reminding. |
| `SMS_PROVIDER` | `console` (default, prints the SMS in the terminal), `httpsms`, `twilio`, `whatsapp`, `android` or `fast2sms`, with that provider's keys. |
| `SMS_ENGLISH_ONLY` | `1` if your SMS gateway garbles regional-language text. |
| `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` | Twilio account and number: real phone calls, and SMS when `SMS_PROVIDER=twilio`. |
| `TWILIO_API_KEY`, `TWILIO_API_SECRET` | Optional Twilio API key for recordings and calls. Without it, the SID and token are used. |
| `PUBLIC_URL` | The server's public `https` address (your ngrok URL). Needed for phone calls and for links in SMS. |
| `LLM_UNDERSTANDING`, `LLM_TIMEOUT_MS` | `off` turns the LLM helper off. The timeout defaults to 1500 ms. |
| `KEEP_CALL_DAYS` | Days before old call text, names and numbers are deleted (default 30, `0` = never). |
| `LOG_PRIVATE` | `1` shows phone numbers and callers' words in the terminal, only for finding a bug. |
| `TRACK_LINK_HOURS` | How long the staff live-location link works (default 6 hours). |
| `REBOOK_RING_SECONDS` | How long to wait for a patient to answer a rebooking call (default 60). |
| `AMBULANCE_DEMO`, `AMBULANCE_PASSWORD` | `1` and a password turn on the demo ambulance agency. `AMBULANCE_DEMO_SPEED` (default 10) is how many times faster than real it moves. |
| `PORT` | Defaults to 3000. |

## Tests and evaluation

```
npm test            # 15 test files, fakes only: no paid API is called
npm run evaluate    # 70 scripted calls: booking success, missed emergencies, false alarms, response time
```

The tests cover emergency rules (105 sentences), emergencies at every step, the LLM helper (with a fake Sarvam), natural booking, the staff alert ladder, privacy, phone calls (with a fake Twilio) and rebooking with the waitlist.

`npm run evaluate` runs typed scripted calls through the real conversation rules, in a throwaway database. It does not include speech-to-text, translation, voice, the LLM helper or network time. Its response time is only JanMitra's own logic per caller turn. The results are saved to `eval-results.json` and shown on `/evaluate.html`.

## Windows setup (step by step)

1. Install **Node.js 22.5 or newer** (LTS) from https://nodejs.org. Check it in PowerShell with `node -v`.
2. Open PowerShell in the project folder (in File Explorer: Shift + right-click → "Open PowerShell window here").
3. `npm.cmd install`
4. `copy .env.example .env`, then `notepad .env`. Set `SARVAM_API_KEY` and `STAFF_PASSWORD`, and optionally `STAFF_CONTACTS`.
5. `npm.cmd test`. Every line should say PASS or show a full score.
6. `npm.cmd start`, then open http://localhost:3000 in Chrome and allow the microphone.
7. If you see "PORT 3000 IS ALREADY IN USE", close the old server window, or run `taskkill /F /IM node.exe` (this stops every Node program).
8. For a phone, or other people's phones, install ngrok (https://ngrok.com/download) and run `ngrok http 3000`. Put the `https://…` address in `PUBLIC_URL` in `.env` and restart the server.

Use `npm.cmd` rather than `npm` if PowerShell says scripts are blocked.

## SMS and phone setup

Run `npm.cmd run check-setup` after every change to `.env`. It says what is set and whether it works, and never prints keys. `npm.cmd run check-setup -- --set-webhook` also points your Twilio number at `PUBLIC_URL/twilio/voice`.

- **SMS: use httpSMS** (`SMS_PROVIDER=httpsms`). Sign in at https://httpsms.com/login. Install the Android app from https://github.com/NdoleStudio/httpsms/releases/latest/download/HttpSms.apk (it is not on the Play Store), then sign the app in by scanning the QR code from https://httpsms.com/phone-api-keys (**CREATE API KEY**, then **VIEW**). Put the account API key from https://httpsms.com/settings (not the phone key) in `HTTPSMS_KEY`, and the SIM's number in `HTTPSMS_FROM`. Keep the phone charged and online, with battery saving off for the app. The SMS go from your own SIM, so there is no DLT registration. Your SIM plan's daily SMS limit applies. A Twilio **trial** cannot send our SMS: Twilio's docs say trials allow only Twilio's templates. A paid Twilio account can (`SMS_PROVIDER=twilio`, international route, no DLT needed).
- **Calls: use a Twilio voice number from outside India.** Twilio's India guide says calls to India can only come from non-Indian numbers. **A Twilio trial is not enough:** it only runs Twilio's sample calls from a shared number, and blocks your own webhook, `<Record>` and `<Dial><Number>`, which JanMitra needs. You need an upgraded (paid) account and your own number. Without it, leave the Twilio settings empty: everything else works. Callers in India dialling a +1 number pay for an international call, so in the demo use **📞 Call me** (Twilio calls you) instead.
- Test SMS: log in, then open `http://localhost:3000/api/test-sms?to=<your number>`.

## Phone test checklist (Twilio)

1. Create a Twilio account, upgrade it (a trial cannot run these calls), complete the compliance profile, and buy a non-Indian number with Voice.
2. In `.env`: `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` (the Twilio number, for example `+1…`), `PUBLIC_URL` (the ngrok https address), `STAFF_PASSWORD`, and `STAFF_CONTACTS` with a second phone you can answer.
3. Start the server and ngrok. In Twilio Console → Phone Numbers → your number → *A call comes in*: **Webhook**, `https://<your-ngrok>/twilio/voice`, **HTTP POST**. Optional: set *Call status changes* to `https://<your-ngrok>/twilio/status`.
4. Call the number and work through these checks:
   - You hear the menu. Press **2**, say "Kannada", and the AI answers in Kannada.
   - Press **0**: the last sentence is repeated.
   - Book an appointment by voice. It appears on `/doctor.html`, and the call shows live as 📞 phone on `/supervisor.html`.
   - Stay silent twice at the menu: staff are alerted.
   - Call again and press **#**. You hear the emergency message. After your next answer, the staff phone rings.
   - On the staff phone: hear the summary, press **2**, and it hangs up without connecting. Then the next contact is called. Press **1**, and you are connected to the caller.
   - With nobody answering, the caller hears that staff could not be reached on the line and will call back.
   - In Twilio Console → Monitor → Recordings, the recordings are gone after each answer.
   - Log in, click **📞 Call me** with your number, and your phone rings with the AI.
5. Not yet tried on a real call: what Twilio does with a fully silent answer (there is a fallback), and the press-1 staff screen. Check both of these first.

## 3-minute demo script

| Time | Do | Say |
|---|---|---|
| 0:00 | Open the call page and the supervisor page side by side (logged in). | "JanMitra answers hospital calls in 10 Indian languages, 24 hours a day." |
| 0:20 | Dial 471, press 2, say "Kannada", then "ನನಗೆ ಜ್ವರ, ಸೋಮವಾರ ಡಾಕ್ಟರ್ ಬೇಕು" (I have fever, I need a doctor on Monday). | "One natural sentence. It picks the department and doctor from the problem, and reads the booking back." |
| 0:55 | Say "after 12", then "yes". Show `/doctor.html`. | "Booked, with an SMS, and the doctor sees the complaint in English." |
| 1:15 | In the same call, say "my father has chest pain and is sweating". | "Safety rules run first on every sentence. Staff are alerted the moment it is said, by SMS and phone, until one accepts." |
| 1:35 | On the supervisor page, the alarm sounds. Click **Accept**. | "Only one person can accept. The caller is told honestly who is coming." |
| 1:55 | Open `/rebook.html`. Pick Dr. Anita Rao and tomorrow, then confirm. Answer the ringing call on the call page and say "yes". | "A doctor is sick: every patient is called in their language, and moved only after a yes. No answer goes to staff." |
| 2:30 | Open `/evaluate.html`. | "70 scripted calls: booking success, zero missed emergencies, zero false alarms. These are measured, not invented." |
| 2:50 | Close. | "It is not a doctor and gives no medical advice. It gets the right human on the line faster." |

Practise once. If the Wi-Fi is slow, type in the call page's text box instead of speaking.

## What works, what is simulated, what still needs setup

**Works and tested:**
- The browser call, in 10 languages (Sarvam speech, translation and voice).
- Booking, rescheduling and cancelling, with natural sentences.
- Emergency detection at any moment, the staff alert ladder, Accept and Resolved, family alert, and live location.
- Staff login, SMS codes, and expiring links.
- Doctor-unavailable rebooking and the waitlist.
- `npm test` and `npm run evaluate`.

**Simulated or demo only:**
- All hospital data (doctors, fees, slots) is synthetic, in `hospital.js`.
- Outbound calls (reminders, rebooking offers) ring on the browser call page unless Twilio is set up.
- SMS is printed in the terminal while `SMS_PROVIDER=console`.
- The evaluation is typed text only: no speech, translation or LLM.
- The emergency rules have not been reviewed by clinicians.

**Still needs setup or a real test:**
- A real SMS provider.
- Real phone calls: a paid Twilio account with its own number, then the phone test checklist above. They have only been tested with a fake Twilio, never on a real phone.
- `PUBLIC_URL` with ngrok, or a deployed server.
- Clinician review of `safety.js`.
- A real hospital system in place of `hospital.js`.

## Files

| File | Purpose |
|---|---|
| `server.js` | Web server, `converse()` (one conversation for browser and phone), menu, language, speech, translation, SMS, staff APIs |
| `flow.js` | Conversation steps: identify, book, reschedule, cancel, offers, escalate |
| `safety.js` | Emergency red-flag rules |
| `voices/` | The fixed sentences, already voiced (English, Kannada, Hindi, Bengali), so a new server does not pay Sarvam for them at every start. No names or numbers. If you change a fixed sentence, start the server once and copy the new files from `cache/` to `voices/` |
| `triage.js`, `evaluate-ai.js` | LLM emergency check, and its test against the real API |
| `llm.js` | LLM helper (Sarvam `sarvam-105b`): understanding only, checked against the hospital data |
| `escalation.js` | Staff alert ladder, accept and resolve |
| `ambulance.js` | Demo ambulance agency: requests, made-up ambulances, arrival estimate |
| `phone.js` | Twilio phone calls: TwiML, signatures, recordings, staff dial-out |
| `rebook.js` | Doctor-unavailable rebooking and the smart waitlist |
| `hospital.js` | Synthetic doctors, slots, holds and leave days |
| `db.js` | SQLite storage |
| `evaluate.js` | `npm run evaluate` |
| `test-*.js` | Tests (`npm test`) |
| `public/` | Call page, login, supervisor, doctor's list, impact, rebooking, evaluation, accept and tracking pages |
