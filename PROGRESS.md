# Upgrade progress (hackathon final)

Not committed: the owner commits and pushes themselves.

| Stage | Status |
|---|---|
| 1. LLM understanding (`llm.js`, Sarvam `sarvam-105b`, v2 chat completions) | Done. Tests: `test-llm.js` |
| 2. Emergency detection (new wording, denial, past events, LLM may only raise) | Done. Tests: `test-safety.js` (105 sentences), `test-flow.js`, `test-llm.js` |
| 3. Natural booking (one-sentence booking, ranges, corrections, alternatives, no double booking) | Done. Tests: `test-booking.js` |
| 4. Safe escalation (staff ladder, Accept/Resolved, honest caller messages) | Done. Tests: `test-escalation.js` |
| 5. Privacy (staff login, SMS code, expiring links, secure IDs, AI notice) | Done. Tests: `test-privacy.js` |
| 6. Real phone calls (Twilio, `phone.js`, shared `converse()`) | Done with fakes. Tests: `test-phone.js`. Needs a real Twilio number to try on a phone. |
| 7. Doctor unavailable + smart waitlist (`rebook.js`, `rebook.html`, holds, one-booking-per-slot rule) | Done. Tests: `test-rebook.js` |
| 8. `npm run evaluate` (70 calls), `evaluate.html`, README (Windows setup, phone checklist, demo script, honest status) | Done |

## Notes
- The LLM never answers callers. Its form is turned into a plain phrase that the rules in `flow.js` handle again, so doctors, fees and slots always come from `hospital.js` and the database.
- `LLM_UNDERSTANDING=off` in `.env` turns it off. `LLM_TIMEOUT_MS` defaults to 1500.
- Live check (25 Dec): Sarvam accepted the strict JSON schema and answered in about 0.5 s.
- Phone: Twilio signature algorithm checked against the official twilio-node 6.4.1 library (test vector in `test-phone.js`); no new dependency.
- Phone, not yet tried on a real call: whether Twilio calls the `<Record>` action for a fully silent answer (a `<Redirect>` fallback is in place), and the `<Number url>` press-1 screen (an empty answer after "1" connects; anything else hangs up the staff leg).
- Evaluation, first run (25 Dec): bookings 24/30, emergencies 22/22, false alarms 0/18. Two failures were the simulated caller answering "yes" to "which department/doctor" (fixed in evaluate.js); four were real gaps ("see an ENT doctor", "meet Dr. X", "need a doctor for...") fixed in the booking intent in flow.js. Now 30/30, 22/22, 0/18. The scripted sentences were written by the same team as the rules, so treat these as a regression check, not independent accuracy.
- After stage 8 (26 Dec): real SMS via httpSMS works; live location by SMS (Google Maps links on movement); SMS rate-limit pause and fewer staff reminders; staff takeover (test-takeover.js, tested by the user in the browser). Real phone calls skipped for the hackathon (a Twilio trial blocks webhooks, recording and dialling; needs a paid account). Still to do: stronger STAFF_PASSWORD before deploy, deploy Monday night.
- Payment option (26 Dec, `pay.js`, `public/pay.html`, `test-payment.js`): asked once at the end of a booking call; UPI by SMS or at the hospital; staff mark it paid. Not yet tried with a real UPI payment.
- LLM emergency check (26 Dec, `triage.js`, `test-triage.js`, `npm run evaluate-ai`): first blind run 15/16 hidden emergencies, 0/16 false alarms. Also fixed: a MEDIUM alert is raised to HIGH when an emergency follows (rules, LLM and # key), and new alerts are saved to the database at once.

## Voice pauses and "no credits" (26 Dec)
- Cause seen in the log: Sarvam 402 "No credits available", plus requests hanging until a timeout. A failed background translation could also stop the whole server.
- Now: 402 is reported once in the terminal, Sarvam is left alone for a minute, and the call goes on with saved prompts and the browser's basic voice. If speech cannot be processed twice in a row, staff are asked to call back.
- Pieces of speech are sized from measured voice times, so the next one is ready before the current one ends. The page asks for all pieces at once.
- A noise that stops the AI no longer counts as an answer: the AI repeats that sentence and carries on.
- Tests: `test-voice.js` (11 checks, fake Sarvam).

## "Are you coming today?" check (27 Dec)
- `attend.js`: SMS about 3 hours before (6 PM the evening before for early appointments), AI call after 30 minutes without an answer, then the doctor's list. Silence never cancels a booking.
- A time is freed only when the patient says no and confirms cancelling, or staff press **Free this slot**. The waiting list is then offered the time.
- `public/coming.html`: the patient's Yes/No page (link in the SMS once `PUBLIC_URL` is set). Demo link on the call page.
- Settings: `ATTENDANCE_CHECK=off` stops it, `ATTENDANCE_HOURS` changes the 3 hours. Tests: `test-attend.js` (30 checks).
- Real SMS is switched off for now (`SMS_PROVIDER=console` in `.env`). Set it back to `httpsms` for the presentation.

## Ambulance agency, demo (28 Dec)
- `ambulance.js`, `public/ambulance.html`: a HIGH emergency and its live location reach a made-up ambulance agency's own screen at the same time as staff. No real service is contacted.
- The caller hears "on the way" only after the agency accepts. Self-harm calls are not sent automatically.
- Settings: `AMBULANCE_DEMO=1`, `AMBULANCE_PASSWORD`. Tests: `test-ambulance.js` (20 checks).
- Fixed: when an emergency came up during a booking, the staff alert showed the booking's health problem ("Knee pain") instead of the emergency.

## "Anyone is okay" (28 Dec)
- When the caller has no preference between two doctors, the AI asks the date first, then picks one who is free that day (and at the time asked for), speaks the caller's language, and has the fewest bookings. Before, it always took the first doctor in the list.
- "First available" at the date question is now the nearest free day, not the 1st of the month. Tests in `test-booking.js`.

## Real spoken Kannada test (29 Dec)
- Spoken calls were run through the real call page with a generated Kannada voice as the microphone and the real Sarvam services.
- Fixed from what speech-to-text really returned: "Sanjay" for sanje (evening), "Firstly", "Nobody is wrong" for anyone is okay, "I came first" for I have come before. A problem said at the family-number question is no longer lost.
- "My knee is paining" alone now starts a booking without needing the LLM.
- New emergency rule for dangerously low sugar. Like all the rules, it needs a clinician's review.
