// Janmitra Health: per-call state machine + receptionist dialogue. All text is English; server.js translates it.
import * as H from "./hospital.js";
import { check as safetyCheck } from "./safety.js";
import * as RB from "./rebook.js";
import * as PAY from "./pay.js";
import * as AT from "./attend.js";
import { KINDS } from "./triage.js";
import { auditLine } from "./privacy.js";
import { forgetPhone, upcoming } from "./forget.js";
export const STATES = ["GREETING", "IDENTIFY", "INTENT", "BOOKING", "RESCHEDULE", "CANCEL", "INFO", "ESCALATED", "FOLLOW_UP", "ENDED"];
export const audit = []; let sink = null; export const setAuditSink = fn => { sink = fn; };                                   // every tool call / state change (shown on supervisor page in Phase 4)
const log = (s, type, detail) => { const e = { ts: new Date().toISOString(), call: s.id, name: s.forgot ? undefined : s.p?.name, type, detail }; audit.push(e); sink?.(e); console.log("AUDIT", type, auditLine(type, detail)); };
const tool = (s, name, args) => { const r = H[name](args); log(s, "tool:" + name, { args, ok: r.ok }); return r; };
const setState = (s, st) => { if (s.state !== st) log(s, "state", { from: s.state, to: st }); s.state = st; };

const INTENTS = [   // order matters: "appointment" appears in many phrases, so book is last
  ["reschedule", "RESCHEDULE", /re-?schedul|change .*(appointment|time|date|slot)|postpone|move .*appointment|another (day|time)/],
  ["cancel", "CANCEL", /cancel|call off|delete .*appointment|remove .*appointment/],
  ["queue", "INFO", /queue|token|waiting|wait time|my turn|how long|crowd/],
  ["prep", "INFO", /prepar|fasting|before (the |my )?(visit|appointment)|what .*(bring|carry)|instruction|documents/],
  ["timings", "INFO", /timing|opd|working hours|visiting hours|when .*(doctor|dr)|which days|doctor.*(available|come)/],
  ["book", "BOOKING", /book|appointment|schedul|consult|\b(see|meet|visit|show (it|this|him|her|me) to) (an? |the |my )?(\w+ )?(doctor|dr\b|physician|specialist)|\bneed (an? |the )?(\w+ )?(doctor|physician|specialist)\b/]];
const DEPTS = [["General Medicine", /general|physician|medicine/], ["Cardiology", /cardio|heart/], ["Orthopedics", /ortho|bone|joint/], ["Pediatrics", /pediatric|paediatric|child|kids/],
  ["Gynecology", /gyn|women|obstetric|maternity/], ["Dermatology", /derma|skin/], ["ENT", /\bent\b|\bears?\b|nose|throat/]];
// The caller describes the problem in their own words; we pick the department, so nobody needs to know department names.
// Checked in order: a child's problem goes to Pediatrics even if it is a fever. Not a diagnosis: only a routing hint, and the caller can change it.
const SYMPTOMS = [["Pediatrics", /\b(child|baby|babies|kid|kids|infant|toddler)\b/], ["Gynecology", /pregnan|period|menstru|white discharge|\bpcod|\bpcos/],
  ["Cardiology", /heart|palpitat|blood pressure|\bbp\b|hypertension/], ["Orthopedics", /bone|joint|knee|back ?pain|backache|shoulder|neck pain|fracture|sprain|arthritis|spine|ankle|wrist|\bhip\b/],
  ["Dermatology", /skin|\brash|\bitch|acne|pimple|hair ?fall|dandruff|eczema|psoriasis/], ["ENT", /\bears?\b|hearing|nose|sinus|throat|tonsil|nosebleed/],
  ["General Medicine", /fever|cold|cough|headache|stomach|vomit|diarr|loose motion|sugar|diabet|\bweak|\btired|body ?pain|infection|check.?up|general/]];
const DENIED = /\b(no|not|without|(don'?t|do not|doesn'?t|does not) have( any)?) [\w' ]{1,25}?(?=\s*(,|\.|\bbut\b|\bjust\b|\bonly\b))/g;   // "no knee pain, just fever": the knee does not count
const symptomDept = low => { const x = low.replace(DENIED, " "); return SYMPTOMS.find(([, re]) => re.test(x))?.[0]; };
const ASK_PROBLEM = "In a few words, what is the health problem? For example, fever, knee pain, or a skin rash.";
// Family contact: asked once, for new patients with none on file. Spoken numbers arrive as digits or words ("nine eight double four...").
const ASK_FAMILY = "One more thing. Tell me a family member's phone number, so we can inform them if there is ever an emergency. If you do not want to, say no.";
const DIG = { zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
export function phoneFrom(text) {                  // -> "+91XXXXXXXXXX" for an Indian mobile number, else null
  let d = "", times = 1;
  for (const w of String(text).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
    if (w === "double") { times = 2; continue; } if (w === "triple") { times = 3; continue; }
    const x = /^\d+$/.test(w) ? w : w in DIG ? String(DIG[w]) : null; if (x === null) continue;
    d += x.length === 1 ? x.repeat(times) : x; times = 1;
  }
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2); else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? "+91" + d : null;
}
// Caregiver booking: "for my mother", "my father has knee pain". Children book for elderly parents (and parents for children):
// the appointment goes in the PATIENT's name, both phones get the reminder, and the caller becomes the patient's family contact.
const SHE = "mother|mom|mum|amma|ajji|grandmother|grandma|granny|wife|daughter|sister|aunt|aunty|auntie|mother-in-law|niece";
const HE = "father|dad|daddy|appa|ajja|grandfather|grandpa|husband|son|brother|uncle|father-in-law|nephew";
const KID = "child|baby|kid|son|daughter|infant";
const REL = `${SHE}|${HE}|child|baby|kid|infant|parent|parents|grandchild|grandson|granddaughter|friend|neighbour|neighbor|relative`;
const FOR_OTHER = new RegExp(`\\b(?:for|of)\\s+(?:my|our)\\s+(${REL})\\b|\\b(?:my|our)\\s+(${REL})(?:'s\\b|\\s+(?:has|is|have|had|needs|feels|got|gets|suffers|complains|can'?t|cannot|was)\\b)`);
export function caregiverOf(text) {                 // -> { rel, she, he, kid } or null
  const m = String(text).toLowerCase().match(FOR_OTHER); if (!m) return null;
  const rel = m[1] || m[2], is = list => new RegExp(`^(${list})$`).test(rel);
  return { rel, she: is(SHE), he: is(HE), kid: is(KID) };
}
const pro = c => c.she ? ["she", "her"] : c.he ? ["he", "his"] : ["they", "their"];
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function ageFrom(text) {                             // "72", "seventy two", "six months" (-> 0), "a hundred and one"
  const low = String(text).toLowerCase(); if (/\bmonths?\b|\bweeks?\b|\bdays? old\b/.test(low)) return 0;
  const d = low.match(/\b(\d{1,3})\b/); if (d) return +d[1] <= 120 ? +d[1] : null;
  let n = null;
  for (const w of low.replace(/[^a-z\s-]/g, " ").split(/[\s-]+/)) {
    if (w === "hundred") n = (n || 1) * 100; else if (TENS[w]) n = (n || 0) + TENS[w];
    else if (T[w] !== undefined) n = (n || 0) + T[w]; else if (U[w] !== undefined && !/^(first|second|third)/.test(w)) n = (n || 0) + U[w];
  }
  return n != null && n <= 120 ? n : null;
}
const ADVICE = /which (medicine|tablet)|what (medicine|tablet)|dosage|\bdose\b|should i take|can i take|prescri|diagnos|is it serious|symptom|what disease|do i have|home remedy|cure/;
const HELP = "You can book, reschedule or cancel an appointment, or ask about doctor timings, fees, Ayushman Bharat, or how to reach the hospital.";
const YES = /\b(yes|yeah|yep|sure|ok|okay|correct|confirm|go ahead|right|please do)\b/, NO = /\b(no|nope|not|don'?t|dont|keep)\b/;
const BYE = /\b(bye|goodbye|good bye|that'?s all|that is all|nothing else|no thank|thank you|thanks)\b|^\s*(no|nope|nothing)\s*[.!]?\s*$|\b(don'?t|do not) (need|want|require) (any |anything|any more |more )?(help|assistance|anything|more)?( else| more| now)?\s*[.!]?\s*$|^\s*(no|nope)\b[\s,.]*((no )?need|(i am|i'm|all|it is|it's) (fine|good|ok|okay|done|enough))\s*[.!]?\s*$/;
const STATE_OF = { book: "BOOKING", reschedule: "RESCHEDULE", cancel: "CANCEL", queue: "INFO", prep: "INFO", timings: "INFO", forget: "INFO" };

const FULL = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"], MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const U = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
const T = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19 };
const Y = { twenty: 20, twentieth: 20, thirty: 30, thirtieth: 30 };
function numWords(s) {                                  // "twenty two" / "twenty-second" -> 22
  const w = s.split(/[\s-]+/), out = [];
  for (let i = 0; i < w.length; i++) {
    const t = w[i].replace(/[.,!?]/g, "");
    if (Y[t] !== undefined) { const nx = (w[i + 1] || "").replace(/[.,!?]/g, ""); if (/^(twenty|thirty)$/.test(t) && U[nx]) { out.push(Y[t] + U[nx]); i++; } else out.push(Y[t]); }
    else if (T[t] !== undefined) out.push(T[t]); else if (U[t] !== undefined) out.push(U[t]); else out.push(w[i]);
  }
  return out.join(" ");
}
export const WARM = ["Are you a new patient, or have you visited us before?", "In a few words, what is the health problem?", "For example, fever, knee pain, or a skin rash.", "Welcome.", "How can I help you today?", "You can book, reschedule or cancel an appointment, or ask about doctor timings, fees, Ayushman Bharat, or how to reach the hospital.",
  "Which department or doctor?", "We have General Medicine, Cardiology, Orthopedics, Pediatrics, Gynecology, Dermatology, ENT.", "Which date would you like to come in?", "Which time suits you?",
  "Is there anything else I can help you with?", "You will get a message with the details.", "Please arrive 15 minutes early.", "Take care.", "Goodbye.", "Which doctor would you like?", "I will choose the available doctor for you.", "Of course, I will book it for your mother.", "What is her name?", "Thank you.", "How old is she?", "How old is he?",
  "First, may I have your name?", "Okay, I will help you book an appointment.", "Okay, an appointment for knee pain.", "Okay, an appointment for fever.",
  // heard in most calls (counted over 33 scripted calls): saved once, then they play at once
  "For your privacy, I have sent a 4 digit code by SMS to your phone.", "Thank you, your number is verified.", "Sorry, I did not understand.", "I am sorry, I am having trouble understanding.", "Which date would you like?", "Of course.", "Okay, let us try again.", "That is fine.", "Thank you, I have saved it.", "Does she have her own mobile phone?", "That is fine, the reminder will come to your phone.", "A doctor's consultation costs 300 rupees.", "JanMitra Hospital is on MG Road, next to the City Bus Stand.", "I am very sorry to hear that.", "Thank you, I have told the staff where you are.", "Alright, nothing was deleted.", "Please say yes or no.", "Please say or type the code.", "One more thing.", "Tell me a family member's phone number, so we can inform them if there is ever an emergency.", "If you do not want to, say no.", "For example, tomorrow, or Monday.", "I can also book an appointment for you.", "Would you like me to connect you to a staff member?", "Please keep your phone with you.", "I have asked a staff member to call you back.", "Is that right?", "We will inform them only in an emergency.", "If yes, tell me the number, and we will send her the reminder too.", "If not, just say no.", "You can pay by cash or UPI at the registration counter.", "Ayushman Bharat cards are accepted at this hospital.", "I have alerted our hospital staff, and they will call you back right away.", "If this is an emergency, please call 112, your local emergency number, now, or ask someone nearby to help you.", "If you can, tell us where you are, for example a nearby landmark.", "They have been alerted.", "Please stay on the line.", "This will delete your name, your phone number, your call history and your health details from this system.", "It cannot be undone.", "Should I delete everything?"];
export function parseDate(low, now = new Date()) {
  low = numWords(low);
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate()), add = n => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };
  if (/day after tomorrow/.test(low)) return add(2);
  if (/tomorrow/.test(low)) return add(1);
  if (/today|tonight|right now/.test(low)) return add(0);
  const wd = FULL.findIndex((f, i) => new RegExp(`\\b(${f}|${f.slice(0, 3)})\\b`).test(low));
  if (wd >= 0) { let n = (wd - base.getDay() + 7) % 7; return add(n || 7); }
  const mm = MON.join("|"); let m, day, mon;
  if ((m = low.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+(${mm})`)))) { day = +m[1]; mon = MON.indexOf(m[2]); }
  else if ((m = low.match(new RegExp(`\\b(${mm})[a-z]*\\s+(\\d{1,2})`)))) { day = +m[2]; mon = MON.indexOf(m[1]); }
  else if ((m = low.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/))) { day = +m[1]; mon = base.getMonth(); }
  else if ((m = low.match(/^\D*\b(\d{1,2})\b\D*$/))) { day = +m[1]; mon = base.getMonth(); }
  else return null;
  let d = new Date(base.getFullYear(), mon, day); if (d < base) d = m[0] && !new RegExp(mm).test(low) ? new Date(base.getFullYear(), mon + 1, day) : new Date(base.getFullYear() + 1, mon, day);
  return d.getDate() === day ? d : null;
}
function pickSlot(low, offered) {
  const o = /\b(first|1st)\b/.test(low) ? 0 : /\b(second|2nd)\b/.test(low) ? 1 : /\b(third|3rd)\b/.test(low) ? 2 : null;
  if (o !== null && offered[o] != null) return offered[o];
  if (/\b(any|whichever|earliest|soonest)\b/.test(low)) return offered[0];
  let near = null;
  for (const m of numWords(low).matchAll(/(\d{1,2})(?:[:.\s](\d{2}))?\s*(a\.?m|p\.?m)?/g)) {   // try every time the caller mentions
    let h = +m[1]; const mi = +(m[2] || 0), ap = m[3];
    if (ap) { if (/p/.test(ap) && h < 12) h += 12; if (/a/.test(ap) && h === 12) h = 0; const t = h * 60 + mi; if (offered.includes(t)) return t; near ??= t; }
    else { const t = offered.find(x => (Math.floor(x / 60) % 12 || 12) === h && x % 60 === mi); if (t != null) return t; }
  }
  if (near != null) { const c = offered.find(x => Math.abs(x - near) <= 15); if (c != null) return c; }   // "11:11" -> 11:00
  if (/\b(one)\b/.test(low)) return offered[0];
  return null;
}

export const reminders = [];                        // scheduled SMS (reminder + post-visit follow-up); server.js sends them when due
export const logGlobal = (type, detail) => { const e = { ts: new Date().toISOString(), call: "-", type, detail }; audit.push(e); sink?.(e); };
const startMs = a => new Date(a.date + "T00:00:00").getTime() + a.time * 60000;
export function unschedule(id) { for (let i = reminders.length - 1; i >= 0; i--) if (reminders[i].apptId === id && !reminders[i].sent) reminders.splice(i, 1); }
function schedule(s, a) {
  unschedule(a.id); const doc = H.doctors.find(d => d.id === a.doctorId).name;
  const by = a.bookedBy ? a.bookedBy.split(",")[0] : a.name;            // whoever manages the booking (the caregiver, or the patient)
  const to = [{ phone: a.phone, name: by, whose: a.bookedBy ? `${a.name}'s appointment` : "your appointment", call: true }];
  if (a.patientPhone && a.patientPhone !== a.phone) to.push({ phone: a.patientPhone, name: a.name, whose: "your appointment" });   // caregiver booking: the patient hears too
  for (const p of to) {
    const base = { phone: p.phone, lang: s.lang, name: p.name, apptId: a.id, sent: false };
    reminders.push({ ...base, type: "reminder", sendAt: startMs(a) - 864e5, text: `JanMitra Health reminder: ${p.whose} is with ${apptText(a)}. Please arrive 15 minutes early and carry ID and previous reports.` });
    if (p.call) reminders.push({ ...base, type: "call", sendAt: startMs(a) - 864e5 });   // AI reminder phone call (rings in the browser demo)
    reminders.push({ ...base, type: "followup", sendAt: startMs(a) + 3 * 36e5, text: `JanMitra Health: thank you for visiting ${doc}. We hope the visit went smoothly. If you have any questions, please call us, or book a follow-up visit. This is an automated message and not medical advice.` });
  }
  log(s, "followup_scheduled", { appt: a.id, phones: to.length });
}
export function startReminderCall(s, apptId) {      // the AI phones the patient: returns what it says first
  const a = H.get_appointment({ id: apptId }); s.dir = "outbound"; setState(s, "INTENT"); s.step = "remindChoice"; s.b = { appt: a }; s.p.patientType = "returning";
  log(s, "outbound_call", { appt: apptId });
  const whose = a.bookedBy && a.name !== s.p.name ? `${a.name} has` : "you have";   // caregiver booking: the reminder call goes to the caregiver
  return `Hello ${s.p.name}, this is JanMitra Health, an AI assistant calling from the hospital. This is a reminder that ${whose} an appointment with ${apptText(a)}. Please press 1 to confirm, 2 to reschedule, or 3 to cancel.`;
}
// "Are you coming today?" (attend.js): the AI calls a patient who did not answer the SMS
export function startAttendCall(s, apptId) {
  const a = H.get_appointment({ id: apptId }); s.dir = "outbound"; setState(s, "INTENT"); s.step = "attend"; s.b = { appt: a }; s.attendId = a.id; s.p.patientType = "returning"; s.verified = true;
  log(s, "attendance_call_answered", { appt: a.id });
  return `Hello ${s.p.name}, this is JanMitra Health, an AI assistant calling from the hospital. This call is saved. ${a.bookedBy ? a.name + " has" : "You have"} an appointment with ${AT.what(a)}. ${ATTEND_ASK(a)}`;
}
const ATTEND_ASK = a => `${a.bookedBy ? `Is ${a.name}` : "Are you"} coming? Press 1 for yes, or 2 for no.`;
// Stage 7: the AI calls a patient with a HELD slot (doctor unavailable, or a freed slot for the waiting list). Moved/booked only after a yes.
export function startOfferCall(s, o) {
  s.dir = "outbound"; setState(s, "INTENT"); s.step = "offerChoice"; s.b = { offer: o }; s.p.patientType = "returning"; s.verified = true;
  log(s, "offer_call", { ref: o.ref, kind: o.kind });
  const hello = `Hello ${o.name}, this is JanMitra Health, an AI assistant calling from the hospital. This call is saved.`;
  if (o.kind === "waitlist") return `${hello} You are on our waiting list. A time has become free with ${o.slot}. I am keeping it for you for ${o.minutes} minutes. Shall I book it for you? Please say yes or no, or press 1 for yes and 2 for no.`;
  return `${hello} I am sorry, ${o.oldDoctor} is not available on ${o.oldDate}, so your appointment at ${o.oldTime} cannot go ahead. I have kept a new time for you: ${o.slot}. Shall I move your appointment to this time? Please say yes or no, or press 1 for yes and 2 for no.`;
}
export const newSession = phone => ({ id: Math.random().toString(36).slice(2, 8), lang: null, phone, state: "GREETING", step: "name", p: { requests: [], notes: [] }, b: {}, fails: 0, confused: 0, ptypeTries: 0, done: false, rate: [], t0: Date.now() });
export const greetText = hello => `${hello}! I am JanMitra Health, an AI assistant for the hospital, not a person. This conversation is saved by the hospital. I cannot give medical advice. May I have your name?`;
export function greet(s, hello, heard) { setState(s, "IDENTIFY"); const ack = remember(s, heard); return ack ? greetText(hello).replace("May I have your name?", ack + " First, may I have your name?") : greetText(hello); }   // heard = what they said at the language question
const EMERGENCY_MSG = "I am very sorry to hear that. I have alerted our hospital staff, and they will call you back right away. If this is an emergency, please call 112, your local emergency number, now, or ask someone nearby to help you.";
const SUICIDE_MSG = "I am really sorry you are feeling this way, and I am glad you told me. You are not alone. I have alerted our staff, and someone will call you back right now. If you are in immediate danger, please call 112 or ask someone nearby to stay with you.";
const note = (s, who, text) => (s.transcript ||= []).push({ ts: new Date().toISOString(), who, text });
// shown = what the caller really said, when "said" is the LLM's plain phrase for it (the transcript keeps the caller's own words)
export function handle(s, said, raw, shown) { s.failed = false; note(s, "caller", shown || said); const r = autofill(s, handleInner(s, said, raw)); note(s, "ai", r); return r; }
const ok = (s, say) => { s.fails = 0; return say; };
const more = (s, say) => { s.p.notes.push(say); s.step = "more"; s.b = {}; return ok(s, say + " Is there anything else I can help you with?"); };
export const LANDMARK_ASK = "If you can, tell us where you are, for example a nearby landmark.";
function escalate(s, urgency, reason, say) {
  s.urgency = urgency; s.reason = reason; setState(s, "ESCALATED"); log(s, "escalation", { urgency, reason });
  if (urgency === "HIGH") { s.step = "landmark"; say += " " + LANDMARK_ASK; }   // emergency: help staff find the caller, even if location sharing is off
  return say;
}
const SOS_WORDS = /emergenc|ambulance|\burgent|help me|save me|\bdying\b|accident|आपात|इमरजेंसी|एम्बुलेंस|एंबुलेंस|बचाओ|मदद करो|ತುರ್ತು|ಎಮರ್ಜೆನ್ಸಿ|ಆಂಬ್ಯುಲೆನ್ಸ್|ಕಾಪಾಡಿ|ಸಹಾಯ ಮಾಡಿ|bachao|madad karo|turtu|kapadi/i;
// Mid-call, words that only mean "emergency" ("help me" and "urgent" are left out: "can you help me book?" must not alarm staff)
const SOS_NOW = /emergenc|ambulance|save me|\bdying\b|आपात|इमरजेंसी|एम्बुलेंस|एंबुलेंस|बचाओ|ತುರ್ತು|ಎಮರ್ಜೆನ್ಸಿ|ಆಂಬ್ಯುಲೆನ್ಸ್|ಕಾಪಾಡಿ|bachao|turtu|kapadi/i;
const NO_ANSWER_MSG = "We could not hear you, so I have alerted our hospital staff. They will call you back. If a life is in danger, call 112 now.";
export function menuEmergency(s, texts) {      // at the language menu: caller said something urgent instead of picking a language (any language)
  const low = texts.filter(Boolean).map(x => x.toLowerCase());
  const rf = safetyCheck(low);
  if (rf?.past) { note(s, "caller", low[0] || ""); return { past: rf }; }           // server asks "Is this happening right now?" in the caller's language
  if (rf) { note(s, "caller", low[0] || ""); log(s, "red_flag", rf); return escalate(s, rf.urgency, `${rf.label} (said at main menu): "${rf.matched}"`, rf.suicide ? SUICIDE_MSG : EMERGENCY_MSG); }
  const kw = low.map(x => x.match(SOS_WORDS)).find(Boolean);
  if (kw) { note(s, "caller", low[0] || ""); return escalate(s, "HIGH", `Caller asked for emergency help at the main menu: "${kw[0]}"`, EMERGENCY_MSG); }
  return null;
}
export function emergencyKey(s, key = "1") {   // emergency key or button, at any moment of the call: skips language, name and intent
  const how = key === "button" ? "pressed the Emergency button" : `pressed ${key} (emergency)`;
  note(s, "caller", `[${how}]`);
  return escalate(s, "HIGH", `Caller ${how} ${s.lang ? "during the call" : "at the main menu, before giving any details"}`, EMERGENCY_MSG);
}
export function noResponse(s, urgency, reason) { note(s, "caller", "[no answer]"); return escalate(s, urgency, reason, NO_ANSWER_MSG); }   // silence is never ignored
export function fail(s, say) {                 // 2 misunderstandings in a row: offer staff (the caller decides)
  s.lastAsk = say; s.failed = true;               // the rules did not understand: llm.js may try once
  if (++s.fails >= 2) { s.prevStep = s.step; s.step = "offerStaff"; return "I am sorry, I am having trouble understanding. Would you like me to connect you to a staff member? Please say yes or no."; }
  return say;
}
// ---------- Payment: asked once, at the end of a call that made a booking. Never in an emergency, and never a condition for the booking. ----------
function askPay(s) {
  if (!PAY.enabled() || s.payAsked || s.state === "ESCALATED" || !PAY.due(s.p.booked).length) return null;
  s.payAsked = true; s.payTries = 0; s.step = "payAsk"; log(s, "payment_asked", { appts: s.p.booked }); return ok(s, payQuestion(s));
}
const payQuestion = s => `The consultation fee is ${H.FEE * PAY.due(s.p.booked).length} rupees, and it is free with an Ayushman or BPL card. Would you like to pay now by UPI? Say yes or press 1, and I will send the payment details by SMS. Say no or press 2 to pay at the hospital.`;
function payLater(s, say) { PAY.setPay(s.p.booked, "hospital"); log(s, "payment_choice", { choice: "hospital" }); return say + " " + end(s); }
export function payUnclear(s) {                    // silence or an unclear answer: ask once more, then simply pay at the hospital
  return ++s.payTries < 2 ? "Sorry, I did not catch that. Say yes or press 1 to pay now by UPI. Say no or press 2 to pay at the hospital." : payLater(s, "That is fine. You can pay at the hospital counter.");
}
function payStep(s, low) {
  if (/re-?schedul|cancel .*(appointment|booking)|(another|one more) appointment/.test(low)) { s.payAsked = false; const h = INTENTS.find(([, , re]) => re.test(low)); return ok(s, startIntent(s, h[0], low)); }
  if (/ayushman|\bbpl\b|ration card|pm-?jay|arogya/.test(low)) return payLater(s, "With an Ayushman or BPL card the consultation is free, so you do not need to pay now. Please bring the card to the hospital.");
  const now = /^\W*(1|one)\W*$|\b(pay (it )?(right )?now|now itself|upi|online|link|send (it|me|the)|google pay|g ?pay|phone ?pe|paytm|(will|want to|can|let me|i'?ll) pay)\b/.test(low);
  const later = /^\W*(2|two)\W*$|\b(hospital|counter|later|after|cash|tomorrow|bye|goodbye|in person|not now|another time|cancel|can'?t|cannot|don'?t|do not|no|nope|not)\b|when (i|we) (come|visit|reach)/.test(low);
  if (later && !(now && !/\b(no|nope|not|don'?t|do not|can'?t|cannot|later|cash|tomorrow|hospital|counter)\b/.test(low))) return payLater(s, "That is fine. You can pay at the hospital counter.");
  if (!now && !YES.test(low)) { const a = info(s, low); return a ? a + " " + payQuestion(s) : payUnclear(s); }
  s.payNeeded = PAY.request(s.p.booked, s.phone, s.lang); log(s, "payment_choice", { choice: "now" });
  return "I am sending the payment details to your phone by SMS. If it does not arrive, you can pay at the hospital counter. Never share your UPI PIN with anyone. " + end(s);
}
const end = s => askPay(s) || goodbye(s);
const goodbye = s => { setState(s, "FOLLOW_UP"); s.done = true; return ok(s, `Thank you for calling JanMitra Health, ${s.p.name}. Take care. Goodbye.`); };
const deptOf = low => DEPTS.find(([, re]) => re.test(low))?.[0];
const docOf = (low, pool = H.doctors) => pool.find(d => d.name.toLowerCase().replace("dr. ", "").split(" ").some(w => w.length > 2 && low.includes(w)));
const apptText = a => `${H.doctors.find(d => d.id === a.doctorId).name} on ${H.fmtDate(a.date)} at ${H.fmtTime(a.time)}`;
const askDept = () => `Which department or doctor? We have ${H.list_departments().departments.join(", ")}.`;

// "Delete my data": asked at any quiet moment of the call, only after the SMS code, and only after a clear yes.
const FORGET = /\b(delete|remove|erase|wipe)\b(?! .*appointment).{0,30}\b(my|our|all|personal)\b.{0,25}\b(data|details|information|info|records?|history|everything)\b|\bforget (about )?me\b/;
function askForget(s) {
  const n = upcoming(s.phone).length; s.step = "forgetConfirm";
  return ok(s, `This will delete your name, your phone number, your call history and your health details from this system. ${n ? `Your ${n === 1 ? "upcoming appointment" : n + " upcoming appointments"} will also be cancelled. ` : ""}It cannot be undone. Should I delete everything? Please say yes or no.`);
}
function doForget(s) {
  const r = forgetPhone(s.phone); if (!r.ok) return more(s, "I could not delete your data now. Please ask at the registration counter.");
  Object.assign(s, { forgot: true, done: true, family: null, transcript: [], b: {} }); s.p.notes = []; s.p.requests = []; s.p.booked = []; setState(s, "FOLLOW_UP");
  log(s, "data_deleted", { calls: r.calls, appointments: r.appointments, open: r.open });         // proof that it was done, with no personal detail
  return ok(s, `Your data is deleted${r.cancelled ? ", and your upcoming appointments are cancelled" : ""}. ${r.open ? "Our staff are still handling your emergency, so that record is deleted when they close it. " : ""}Thank you for calling JanMitra Health. Goodbye.`);
}
const PRIVATE = ["reschedule", "cancel", "queue", "forget"];  // these show or change existing bookings: the web page needs an SMS code first
function startIntent(s, key, low) {
  if (PRIVATE.includes(key) && !s.verified) {
    s.p.intent = key; s.otpFor = { key, low }; s.step = "otp"; s.otpNeeded = true; log(s, "otp_sent", {});
    return "For your privacy, I have sent a 4 digit code by SMS to your phone. Please say or type the code.";
  }
  s.p.intent = key; setState(s, STATE_OF[key]); s.b = {};
  if (key === "queue") return queue(s);
  if (key === "forget") return askForget(s);
  if (key === "cancel" || key === "reschedule") return pickAppt(s, key);
  if (key === "book") {                          // the problem first: it picks the department and goes to the doctor in English
    s.b.trigger = low; s.b.pre = prefill(low);   // "Book Dr. Anita Rao tomorrow at 11 am for fever": keep every detail already given
    const pr = s.b.pre.problem || (caregiverOf(low) ? null : s.p.heard); s.p.heard = null;
    if (pr || (s.b.pre.doctor && s.b.pre.date)) { s.step = "problem"; s.b.problemText = pr || "Not stated"; return step(s, (pr || "").toLowerCase()); }
    s.step = "problem"; return ASK_PROBLEM;
  }
  s.step = key === "timings" ? "infoDept" : "prepDept";
  return step(s, low);
}
function queue(s) {
  const r = tool(s, "get_queue_status", { phone: s.phone });
  if (!r.ok) { const n = tool(s, "find_appointments", { phone: s.phone }).appts[0]; return more(s, n ? `You have no appointment today. Your next appointment is with ${apptText(n)}.` : "I could not find an appointment today under your number. I can book one for you."); }
  const t = r.waitMin ? `about ${r.waitMin} minutes` : "no wait";
  return more(s, `Your appointment is with ${apptText(r.appt)}. Your token number is ${r.token}. There are ${r.ahead} patients ahead of you, so the estimated wait is ${t}.`);
}
function pickAppt(s, key) {
  const a = tool(s, "find_appointments", { phone: s.phone }).appts;
  if (!a.length) return more(s, "I could not find any upcoming appointment under your number. I can book a new one for you.");
  s.b.appts = a; s.b.kind = key;
  if (a.length === 1) return chooseAppt(s, a[0]);
  s.step = "pick"; return `You have ${a.length} appointments. ${a.map((x, i) => `${["First", "Second", "Third", "Fourth"][i]}: ${apptText(x)}`).join(". ")}. Which one?`;
}
function chooseAppt(s, a) {
  s.b.appt = a;
  if (s.b.kind === "cancel") { s.step = "cancelConfirm"; return `Do you want me to cancel your appointment with ${apptText(a)}?`; }
  s.b.doctor = H.doctors.find(d => d.id === a.doctorId); s.step = "date";
  return `Sure. Your appointment is with ${apptText(a)}. Which new date would you like?`;
}
const offer = s => offerList(s, s.b.slots);

// ---------- Natural booking: details given in one go, time ranges, corrections ----------
const DATE_WORDS = /\b(today|tonight|tomorrow|day after|next week|(sun|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?)(day)?|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(tember)?|oct(ober)?|nov(ember)?|dec(ember)?|\d{1,2}(st|nd|rd|th))\b/;
const dateIn = low => DATE_WORDS.test(numWords(low).replace(/\b(1st|2nd|3rd|first|second|third)\s+(one|slot|option|time)\b/g, "")) ? parseDate(low) : null;   // "the first one" is a slot, not the 1st
function timeOf(low) {                             // "11 am", "11:30", "at 3", "12 pm", "noon" -> minutes after midnight (clinic hours guess for a bare hour)
  low = numWords(low); if (/\bnoon\b/.test(low)) return 720;
  const m = low.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)/) || low.match(/\bat (\d{1,2})(?:[:.](\d{2}))?\b(?!\s*(st|nd|rd|th|of|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/) || low.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*o'?\s*clock/);
  if (!m) return null; let h = +m[1]; const mi = +(m[2] || 0), ap = m[3]; if (h > 23 || mi > 59) return null;
  if (ap) { if (/p/.test(ap) && h < 12) h += 12; if (/a/.test(ap) && h === 12) h = 0; } else if (h >= 1 && h <= 7) h += 12;   // "at 3" means 3 PM at a clinic
  return h * 60 + mi;
}
function rangeOf(low) {                            // "between 10 and 12", "2 to 4", "anything after 12", "in the morning", "earliest", "latest"
  const two = numWords(low).match(/\b(?:between |from )?(\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)\s*(?:to|and|till|until|-)\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(?!\s*(?:\d|days?|weeks?|months?|years?|hours?|minutes?|times?|st\b|nd\b|rd\b|th\b))/);
  if (two && (/\bto\b|till|until|-/.test(two[0]) || /between/.test(two[0]))) { const a = timeOf("at " + two[1].trim()), z = timeOf("at " + two[2].trim()); if (a != null && z != null && z > a) return { min: a, max: z - 1, label: `between ${H.fmtTime(a)} and ${H.fmtTime(z)}` }; }
  const after = low.match(/\b(after|from|later than|past)\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|o'?\s*clock)?|noon)/), before = low.match(/\b(before|by|earlier than)\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|o'?\s*clock)?|noon)/);
  const at = x => timeOf("at " + x.replace(/o'?\s*clock/, "").trim()) ?? timeOf(x);
  if (after) return { min: at(after[2]), label: "after " + after[2] };
  if (before) return { max: at(before[2]) - 1, label: "before " + before[2] };
  if (/\bmorning\b/.test(low)) return { max: 719, label: "in the morning" };
  if (/\bafternoon\b/.test(low)) return { min: 720, max: 959, label: "in the afternoon" };
  if (/\bevening\b/.test(low)) return { min: 960, label: "in the evening" };
  if (/\b(earliest|soonest|first available|as early as)\b/.test(low)) return { pick: "first", label: "earliest" };
  if (/\b(latest|last slot|as late as)\b/.test(low)) return { pick: "last", label: "latest" };
  return null;
}
function offerRange(s, rg) {
  const b = s.b, fit = b.slots.filter(x => (rg.min == null || x >= rg.min) && (rg.max == null || x <= rg.max));
  if (rg.pick) return chooseTime(s, rg.pick === "first" ? b.slots[0] : b.slots[b.slots.length - 1]);
  if (!fit.length) return `${b.doctor.name} is not available ${rg.label} on ${H.fmtDate(b.date)}. ` + offerList(s, b.slots);
  if (fit.length === 1 || (s.step === "slot" && String(b.offered) === String(fit))) return chooseTime(s, fit[0]);   // only one time, or the same range said again: suggest the first one
  return offerList(s, fit);
}
const PAGE = 3;                                    // times read out at a time: more is hard to remember on a call
const shown = b => (b.offered || []).slice((b.page || 0) * PAGE, (b.page || 0) * PAGE + PAGE);
// Wording is chosen for the translator (checked by translating back): in Kannada "is free" became "is not available", "has free time" became "has a holiday"
// and "fully booked" became "is available". So: "is available" / "is not available", and one time range per sentence.
function offerList(s, o, page = 0) {               // the free hours as a range, then three plain times
  const b = s.b, again = b.again; b.offered = o; b.page = page; b.again = false; s.step = "slot";
  const times = shown(b).map(H.fmtTime).join(", or ");
  return `${again ? `You can also come at ${times}.` : `On ${H.fmtDate(b.date)}, ${b.doctor.name} is available ${H.freeRanges(o).join(". Also available ")}. You can come at ${times}.`} Which time suits you?`;
}
function moreTimes(s) {
  const b = s.b; if ((b.page + 1) * PAGE < b.offered.length) { b.again = true; return offerList(s, b.offered, b.page + 1); }
  if (b.offered.length > PAGE) return "Those are all the times. " + offerList(s, b.offered);
  return b.offered.length < b.slots.length ? offer(s) : `There are no more times that day. ${offer(s)} Or tell me another date.`;
}
function ordinal(s, low) {                         // "the second one": one of the times just read out
  const w = low.match(/\b(first|second|third|1st|2nd|3rd)\b/); return w && dateIn(low) == null ? shown(s.b)[{ f: 0, s: 1, t: 2, 1: 0, 2: 1, 3: 2 }[w[1][0]]] ?? null : null;
}
function atTime(s, t) {                            // the caller asked for this exact time
  const b = s.b; if (b.slots.includes(t)) return chooseTime(s, t);
  if (t === b.doctor.end * 60 && b.slots.includes(t - H.SLOT)) return `The last appointment before ${H.fmtTime(t)} is at ${H.fmtTime(t - H.SLOT)}. ` + chooseTime(s, t - H.SLOT);   // "10 AM to 1 PM" ... "1 PM"
  const near = t % H.SLOT ? b.slots.find(x => Math.abs(x - t) <= H.SLOT / 2) : null;   // 10:15 or 10:20: visits start on the hour and half hour
  return near != null ? `The closest time is ${H.fmtTime(near)}. ` + chooseTime(s, near) : notFree(s, t);
}
function notFree(s, t) {                           // the asked time is taken or outside hours: name the nearest free time
  const near = [...s.b.slots].sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
  return `${s.b.doctor.name} is not available at ${H.fmtTime(t)} on ${H.fmtDate(s.b.date)}. ` + (near != null ? `The closest available time is ${H.fmtTime(near)}. ` + offerList(s, s.b.slots, Math.floor(s.b.slots.indexOf(near) / PAGE)) : "Would you like another date?");
}
function chooseTime(s, t) {                        // read everything back and get a clear yes before acting
  const b = s.b; b.time = t;
  if (b.appt) { s.step = "rescheduleConfirm"; return `Shall I move your appointment to ${b.doctor.name}, on ${H.fmtDate(b.date)} at ${H.fmtTime(t)}? Please say yes or no.`; }
  s.step = "confirm"; return `Shall I book ${b.patient ? b.patient.name + "'s" : "your"} appointment with ${b.doctor.name}, on ${H.fmtDate(b.date)} at ${H.fmtTime(t)}? Please say yes or no.`;
}
function changeOf(s, low) {                        // another doctor or another date, keeping everything else
  const b = s.b, d = docOf(low), day = dateIn(low), t = timeOf(low);
  if (d) b.any = null;                             // a doctor was named: that is a preference
  if (d && d.id !== b.doctor.id) { b.doctor = d; b.pre = { ...(b.pre || {}), time: t ?? b.time ?? null }; s.step = "date"; return step(s, dateWords(day ? H.dkey(day) : b.date)); }
  if (day && H.dkey(day) !== b.date) { b.pre = { ...(b.pre || {}), time: t ?? b.time ?? null }; s.step = "date"; return step(s, low); }
  return null;
}
function correction(s, low) {                      // at the read-back: change only what the caller corrects
  const b = s.b, ch = changeOf(s, low); if (ch) return ch;
  const t = timeOf(low), sw = anySwitch(s, low);
  if (t != null && t !== b.time) return sw + (b.slots ? atTime(s, t) : notFree(s, t));
  const rg = rangeOf(low); if (rg && b.slots) return sw + offerRange(s, rg);
  return null;
}
function alternatives(s, date) {                   // a full day: the nearest free day for this doctor, or another doctor that day
  const b = s.b, now = new Date(date + "T00:00:00");
  let near = null; for (let i = 1; i <= 21 && !near; i++) { const d = new Date(now); d.setDate(d.getDate() + i); if (H.get_available_slots({ doctorId: b.doctor.id, date: H.dkey(d) }).ok) near = H.dkey(d); }
  const doc = H.doctors.find(x => x.dept === b.doctor.dept && x.id !== b.doctor.id && H.get_available_slots({ doctorId: x.id, date }).ok);
  b.alt = { near, doc, docDate: date };
  const parts = [near && `The nearest available day for ${b.doctor.name} is ${H.fmtDate(near)}.`, doc && `${doc.name}, also in ${b.doctor.dept}, is available on ${H.fmtDate(date)}.`].filter(Boolean);
  return parts.length ? parts.join(" ") + ` Would you like ${near ? "the nearest day" : ""}${near && doc ? ", or " : ""}${doc ? doc.name : ""}? Or tell me another date.` : "Which other date would you like?";
}
// "I have a fever, I need to see a doctor": the part that names the problem, so it is never asked again
const problemIn = low => low.replace(DENIED, " ").split(/[,.;!?]|\b(?:and|so|please|because)\b|(?=\b(?:my|i have|i am|i need|i want|i would)\b)/).map(x => x.trim()).find(x => symptomDept(x) && !/\b(book|appointments?|doctors?|dr|specialists?|departments?|clinic|consult\w*|timings?|medicine)\b/.test(x)) || null;
export function prefill(low) {                     // details said together with "book": doctor, department, date, time or range, problem
  const d = docOf(low), day = dateIn(low), pr = low.match(/\bfor (?:my |a |an |the )?(.+?)(?=\s+(?:on|at|tomorrow|today|with|next|this|in the)\b|\s+(?:after|before|from)\s+(?:\d|noon)|[,.?!]|$)/);
  const span = pr && /^(the )?(last |past |almost |about |over )*(\d+|a|an|one|two|three|four|five|six|seven|many|some|few|several|long)\s*(few )?(to \d+ )?(hour|day|week|month|year|time)s?\b/.test(pr[1]);   // "for two weeks" is how long, not what: then the sentence itself is the problem
  if (span && symptomDept(low)) return { doctor: d || null, date: day ? H.dkey(day) : null, time: timeOf(low), range: rangeOf(low), problem: low.charAt(0).toUpperCase() + low.slice(1, 120) };
  const problem = pr && !span && !caregiverOf("for my " + pr[1]) && !dateIn(pr[1]) && timeOf(pr[1]) == null && !docOf(pr[1]) && !/^(an? )?(appointment|check|consult|visit|doctor)/.test(pr[1]) ? pr[1].trim() : problemIn(low);
  return { doctor: d || null, date: day ? H.dkey(day) : null, time: timeOf(low), range: rangeOf(low), problem: problem ? problem.charAt(0).toUpperCase() + problem.slice(1) : null };
}
// ---------- "Anyone is okay": the caller has no preference between the doctors of a department ----------
// The date is asked first. Then: free that day (and at the time asked for), speaks the caller's language, fewest bookings that day.
const ANY_DOC = /\b(any|anyone|anybody|whoever|whichever|either|both|someone|somebody|first available|earliest|soonest|no (particular |special )?(preference|choice)|(no one|nobody) in particular|you (\w+ )?(choose|decide|pick|select|suggest|tell|say)|up to you|your (choice|wish)|as you (wish|like)|(does|do) ?n[o']?t (matter|mind|care)|don'?t (mind|care|know|have (a|any) preference)|nobody|no one|not sure|no idea|suggest|recommend|all (are |is )?(fine|ok|okay|good))\b/;
const BEST_DOC = /\b(best|better|good|specialist|experienced|senior|expert)\b/;   // "who is better?": the AI never ranks doctors
const NEAREST = /\b(first|1st|earliest|soonest|nearest|closest|next)\s+(available|free|possible|open)(\s+(date|day|time|slot|appointment|one))?\b|\b(earliest|soonest|nearest|as (early|soon) as possible|asap|(any|whichever|whatever) ?(day|date|time)|whenever)\b/g;
const LANG_NAME = { "kn-IN": "Kannada", "hi-IN": "Hindi", "ta-IN": "Tamil", "te-IN": "Telugu", "ml-IN": "Malayalam", "mr-IN": "Marathi", "bn-IN": "Bengali", "gu-IN": "Gujarati", "pa-IN": "Punjabi" };
function wantOf(low, pre) {                        // the time asked for, if any: { time } or { min, max }
  const t = timeOf(low) ?? pre?.time ?? null;
  if (t != null) return { time: t };
  const rg = rangeOf(low) || pre?.range; return rg && !rg.pick ? rg : null;
}
const suits = (slots, w) => !w || slots.some(x => w.time != null ? Math.abs(x - w.time) <= H.SLOT / 2 : (w.min == null || x >= w.min) && (w.max == null || x <= w.max));
function pickAny(s, date, want, strict) {
  const speaks = d => d.languages.includes(LANG_NAME[s.lang]) ? 1 : 0;
  const free = s.b.any.map(d => ({ d, slots: H.get_available_slots({ doctorId: d.id, date }).slots || [], busy: H.affected_appointments({ doctorId: d.id, date }).length })).filter(x => x.slots.length);
  const fit = free.filter(x => suits(x.slots, want)), pool = fit.length || strict ? fit : free;
  return pool.sort((a, b) => speaks(b.d) - speaks(a.d) || a.busy - b.busy)[0]?.d || null;
}
function nearestDay(docs) {                        // the first day, from today, on which one of these doctors has a free time
  for (let i = 0; i <= 21; i++) { const d = new Date(H.now()); d.setDate(d.getDate() + i); if (docs.some(x => H.get_available_slots({ doctorId: x.id, date: H.dkey(d) }).ok)) return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  return null;
}
function anySwitch(s, low) {                       // no preference, and the time asked for only suits the other doctor: change to that doctor
  const b = s.b; if (!b.any || b.appt || !b.date || dateIn(low)) return "";
  const want = wantOf(low); if (!want || suits(b.slots || [], want)) return "";
  const d = pickAny(s, b.date, want, true); if (!d || d.id === b.doctor.id) return "";
  b.doctor = d; b.slots = H.get_available_slots({ doctorId: d.id, date: b.date }).slots; b.offered = b.slots; b.page = 0; log(s, "doctor_chosen", { doctor: d.name, why: "free at the time asked for" });
  return `${d.name} is available at that time. `;
}
// The date, the time or a part of the day said before we asked for it ("knee pain, Thursday at 10 am"): kept, and used when that question comes up.
function keepDetails(s, low) {
  if (!["problem", "dept", "doctor", "date"].includes(s.step)) return;
  if (s.step === "problem" && /\b(since|last|past|ago|from|started|began|yesterday|every|night|days|weeks?|months?|years?)\b/.test(low)) return;      // "fever since Monday" is about the illness
  const day = s.step === "date" ? null : dateIn(low), tm = timeOf(low), rg = tm == null ? rangeOf(low) : null; if (!day && tm == null && !rg) return;
  const p = (s.b.pre ||= {}); if (day) p.date = H.dkey(day); if (tm != null) { p.time = tm; p.range = null; } else if (rg && !rg.pick) { p.range = rg; p.time = null; }
}
function autofill(s, r) {                          // after each step, use details the caller already gave instead of asking again
  const p = s.b?.pre; if (!p) return r;
  for (let i = 0; i < 4; i++) {
    if (s.step === "date" && p.date) { const d = p.date; p.date = null; r = step(s, dateWords(d)); continue; }
    if (s.step === "slot" && (p.time != null || p.range)) { const tm = p.time, rg = p.range; p.time = null; p.range = null;
      r = tm != null ? atTime(s, tm) : offerRange(s, rg); continue; }
    break;
  }
  return r;
}

function route(s, low, pre = "") {               // the problem picks the department; a named department or doctor wins; a child goes to Pediatrics
  const b = s.b, text = (b.trigger || "") + " " + low, d = docOf(text), named = d?.dept || deptOf(text);
  const child = b.patient?.age != null && b.patient.age < 14, dept = named || (child ? "Pediatrics" : symptomDept(low));
  if (!dept) { s.step = "dept"; return ok(s, pre + (b.problem ? "Thank you, I have noted that for the doctor. " : "") + askDept()); }
  s.step = "dept"; const next = step(s, (d ? d.name : dept).toLowerCase());
  return pre + (named ? next : `For that, the right department is ${dept}. ${next}`);
}
function info(s, low) {                            // hospital information: fees, Ayushman Bharat, documents, address, hours, pharmacy, lab, facilities
  const r = H.hospital_info({ text: low }); if (!r.ok) return null;
  if (r.topic === "documents" && deptOf(low)) return null;          // "what to bring for Pediatrics": the department's own instructions
  log(s, "hospital_info", { topic: r.topic });
  return r.text + (r.topic === "ayushman" || r.topic === "fees" ? " I can also book an appointment for you." : "");
}
const nameFrom = t => t.replace(/^(my name is|i am|i'm|this is|it is|it's|name is|call me|(her|his|their|the patient'?s|patient) name is|she is|he is|she's|he's)\s+/i, "")
  .replace(/[^\p{L}\s'-]/gu, "").trim().split(/\s+/).slice(0, 3).join(" ");
const titleCase = n => n.replace(/(^|\s)(\p{L})/gu, (m, a, c) => a + c.toUpperCase());
const patientName = s => s.b.patient?.name || s.p.name;

function step(s, low) {
  const b = s.b;
  switch (s.step) {
    case "problem": {                             // what is wrong, in the caller's words (already in English)
      const said = (b.problemText || low).trim();
      b.problem = /^(i )?(don'?t|do not) know|^no idea|^nothing\b/.test(low) ? "" : said.charAt(0).toUpperCase() + said.slice(1);
      s.p.problem = b.problem; log(s, "complaint", { said: b.problem });
      const c = !b.patient && caregiverOf((b.trigger || "") + " " + low);
      if (c) {                                       // booking for someone else: get the patient's details first
        b.care = c; b.routeText = low; s.step = "patientName"; log(s, "caregiver_booking", { relation: c.rel });
        return ok(s, `Of course, I will book it for your ${c.rel}. What is ${pro(c)[1]} name?`);
      }
      return route(s, low);
    }
    case "patientName": {
      const name = nameFrom(low); if (!name) return fail(s, "Sorry, I did not catch the patient's name. Could you say it again?");
      b.patient = { name: titleCase(name) }; s.step = "patientAge";
      return ok(s, `Thank you. How old is ${b.care.she || b.care.he ? pro(b.care)[0] : "the patient"}?`);
    }
    case "patientAge": {
      const a = ageFrom(low);
      if (a == null && (b.ageTries = (b.ageTries || 0) + 1) < 2) return "Please tell me the age in years, for example 70.";
      b.patient.age = a;
      if ((a != null && a < 14) || (a == null && b.care.kid)) return route(s, b.routeText, "Thank you. ");   // a child: no phone of their own to ask about
      const [p0, p1] = b.care.she || b.care.he ? pro(b.care) : ["the patient", "their"];
      s.step = "patientPhone"; return ok(s, `Does ${p0} have ${p1} own mobile phone? If yes, tell me the number, and we will send ${p1 === "their" ? "them" : p1 === "his" ? "him" : "her"} the reminder too. If not, just say no.`);
    }
    case "patientPhone": {
      const ph = phoneFrom(low);
      if (ph && ph !== s.phone) { b.pp = ph; s.step = "patientPhoneConfirm"; return ok(s, `I heard ${ph.slice(3).split("").join(" ")}. Is that right?`); }
      if (ph === s.phone || /\b(no|nope|skip|don'?t|doesn'?t|not|none|same)\b/.test(low) || (b.ppTries = (b.ppTries || 0) + 1) >= 2) return route(s, b.routeText, "That is fine, the reminder will come to your phone. ");
      return "Sorry, I could not catch a 10-digit mobile number. Please say it again, or say no.";
    }
    case "patientPhoneConfirm": {
      if (YES.test(low) && !/\b(no|not)\b/.test(low)) { b.patient.phone = b.pp; return route(s, b.routeText, "Thank you. "); }
      if (NO.test(low)) { s.step = "patientPhone"; return "Please say the number again, or say no."; }
      return `Is ${b.pp.slice(3).split("").join(" ")} right? Please say yes or no.`;
    }
    case "infoDept": case "prepDept": case "dept": {
      const d = docOf(low), dept = d?.dept || deptOf(low) || symptomDept(low);
      if (!dept) return fail(s, askDept());
      if (s.step === "prepDept") return more(s, tool(s, "get_visit_instructions", { dept }).text);
      const docs = tool(s, "list_doctors", { dept }).doctors;
      if (s.step === "infoDept" && symptomDept(low) && !deptOf(low)) s.p.heard = b.problemText || prefill(low).problem;
      if (s.step === "infoDept") return more(s, (d ? [d] : docs).map(x => H.doctor_timings(x) + ".").join(" "));
      if (d) { b.doctor = d; s.step = "date"; return `Certainly. ${d.name} in ${dept}. Which date would you like to come in?`; }
      if (docs.length === 1) { b.doctor = docs[0]; s.step = "date"; return `${dept} has ${docs[0].name}. Which date would you like to come in?`; }
      b.docs = docs; s.step = "doctor"; if (/\b(any|whichever) (available |good )?doctor\b|\bwhoever\b/.test(b.trigger || "")) return step(s, "any doctor");   // already said it does not matter
      return `In ${dept} we have ${docs.map(x => x.name).join(" and ")}. Which doctor would you like?`;
    }
    case "doctor": {
      const best = BEST_DOC.test(low), any = ANY_DOC.test(low) || best;
      const d = docOf(low, b.docs) || (any ? null : /\bfirst\b/.test(low) ? b.docs[0] : /\bsecond\b/.test(low) ? b.docs[1] : null);
      if (!d && any) {
        const day = dateIn(low), soon = /\b(first available|earliest|soonest)\b/.test(low) && nearestDay(b.docs), w = wantOf(low);
        b.any = b.docs; b.doctor = b.docs[0]; s.step = "date";       // the doctor is chosen for real once the date is known
        b.pre = { ...(b.pre || {}), ...(day || soon ? { date: b.pre?.date && !day ? b.pre.date : H.dkey(day || soon) } : {}), ...(w ? { time: w.time ?? null, range: w.time == null ? w : null } : {}) };
        return ok(s, (best ? `Both are ${b.docs[0].dept} doctors. ` : "") + "I will choose the available doctor for you. Which date would you like to come in?");
      }
      if (!d) return fail(s, `Please say ${b.docs.map(x => x.name).join(" or ")}. If both are okay, say any doctor.`);
      b.doctor = d; s.step = "date"; return ok(s, `${d.name}. Which date would you like to come in?`);
    }
    case "date": {
      if (b.alt) {                                 // we offered the nearest free day or another doctor
        const a = b.alt, other = a.doc && docOf(low, [a.doc]); b.alt = null;
        if (other) { b.doctor = other; b.any = null; return step(s, dateWords(a.docDate)); }
        if (a.near && (YES.test(low) || /\b(nearest|earliest|first|that)\b/.test(low)) && !dateIn(low)) return step(s, dateWords(a.near));
      }
      const soon = low.search(NEAREST) >= 0, d = soon ? dateIn(low.replace(NEAREST, " ")) || nearestDay(b.any || [b.doctor]) : parseDate(low);   // "first available" is the nearest free day, not the 1st
      if (!d) return fail(s, "Which date would you like? For example, tomorrow, or Monday.");
      let why = "";
      if (b.any) {
        const named = docOf(low, b.any), want = wantOf(low, b.pre);
        if (named) { b.doctor = named; b.any = null; }
        else {
          const best = pickAny(s, H.dkey(d), want);
          if (!best) { const next = nearestDay(b.any), dept = b.doctor.dept; if (next) b.doctor = pickAny(s, H.dkey(next)); return ok(s, `No doctor in ${dept} is available on ${H.fmtDate(H.dkey(d))}. ` + alternatives(s, H.dkey(d))); }
          b.doctor = best; const l = LANG_NAME[s.lang]; if (l && best.languages.includes(l)) why = `${best.name} speaks ${l}. `;
          if (want && !b.pre?.time && !b.pre?.range) b.pre = { ...(b.pre || {}), time: want.time ?? null, range: want.time == null ? want : null };
          log(s, "doctor_chosen", { doctor: best.name, why: "no preference: free that day, language, fewest bookings" });
        }
      }
      const r = tool(s, "get_available_slots", { doctorId: b.doctor.id, date: H.dkey(d) });
      if (!r.ok) return ok(s, r.reason + " " + alternatives(s, H.dkey(d)));
      b.date = H.dkey(d); b.slots = r.slots; return ok(s, why + offer(s));
    }
    case "slot": {
      if (/\b(another|other) (day|date)\b|different (day|date)/.test(low)) { s.step = "date"; return "Sure. Which date would you like?"; }
      const no = ordinal(s, low); if (no != null) return ok(s, chooseTime(s, no));
      const ch = changeOf(s, low); if (ch) return ch;      // a new date or doctor
      const sw = anySwitch(s, low), rg = rangeOf(low); if (rg) return ok(s, sw + offerRange(s, rg));
      if (/\b(later|more|other|different)\b/.test(low)) return ok(s, moreTimes(s));
      const t = pickSlot(low, b.offered) ?? (b.slots.includes(timeOf(low)) ? timeOf(low) : null);
      if (t == null && timeOf(low) != null) return ok(s, sw + atTime(s, timeOf(low)));
      if (t == null) return fail(s, `Please say a time, for example ${H.fmtTime(shown(b)[0])}.`);
      return ok(s, sw + chooseTime(s, t));
    }
    case "rescheduleConfirm": {                    // read back before changing anything
      if (YES.test(low) && !/\b(no|not)\b/.test(low)) {
        const r = tool(s, "reschedule_appointment", { id: b.appt.id, date: b.date, time: b.time });
        if (!r.ok) { s.step = "date"; return ok(s, r.reason + " Which date would you like?"); }
        s.p.requests.push(`Rescheduled to ${apptText(r.appt)} (ID ${r.appt.id})`); schedule(s, r.appt);
        return more(s, `Done. Your appointment ${r.appt.id} is now with ${apptText(r.appt)}.`);
      }
      const c = correction(s, low); if (c) return c;
      if (NO.test(low)) { s.step = "date"; return ok(s, "No problem. Which date would you like instead?"); }
      return fail(s, "Please say yes to move it, or no to change it.");
    }
    case "confirm": {
      if (/\b(no|but|instead|change|make it|rather|actually)\b/.test(low)) { const c = correction(s, low); if (c) return c; }
      if (YES.test(low)) {
        const P = b.patient;                         // set when the caller is booking for someone else
        const r = tool(s, "book_appointment", { name: patientName(s), phone: s.phone, doctorId: b.doctor.id, date: b.date, time: b.time, complaint: b.problem, lang: s.lang,
          ptype: P ? null : s.p.patientType, age: P?.age, bookedBy: P ? `${s.p.name}, for their ${b.care.rel}` : null, patientPhone: P?.phone });
        if (!r.ok) { s.step = "date"; return r.reason + " Which date would you like?"; }
        (s.p.booked ||= []).push(r.appt.id);
        s.p.requests.push(`Booked ${apptText(r.appt)} for ${patientName(s)} (ID ${r.appt.id})`); schedule(s, r.appt);
        if (!P) return more(s, `Your appointment is confirmed with ${apptText(r.appt)}. Your appointment ID is ${r.appt.id}. You will get a message with the details. Please arrive 15 minutes early.`);
        if (P.phone && !H.get_family({ phone: P.phone })) {   // the caregiver becomes the patient's emergency contact
          H.set_family({ phone: P.phone, family: s.phone, name: P.name }); log(s, "family_saved", { ending: s.phone.slice(-4), for: "patient" });
        }
        const [, p1] = b.care.she || b.care.he ? pro(b.care) : [, "their"];
        return more(s, `${P.name}'s appointment is confirmed with ${apptText(r.appt)}. The appointment ID is ${r.appt.id}. You will get a message with the details${P.phone ? `, and so will ${P.name}` : ""}.${P.phone ? ` If ${P.name} ever calls us with an emergency, we will inform you.` : ""} Please bring ${p1} previous reports, and arrive 15 minutes early.`);
      }
      const c = correction(s, low); if (c) return c;     // "No, make it 12 PM" changes only the time
      if (NO.test(low)) { s.step = "date"; return "No problem. Which date would you like instead?"; }
      return fail(s, "Please say yes to confirm, or no to change it.");
    }
    case "offerChoice": {                        // Stage 7 offer call: yes moves/books the held slot, no goes to staff (or the next waiting patient)
      const o = b.offer, y = /^\s*1\b/.test(low) || (YES.test(low) && !NO.test(low)), n = /^\s*2\b/.test(low) || (NO.test(low) && !YES.test(low));
      if (!y && !n) return fail(s, "Please say yes or no, or press 1 for yes and 2 for no.");
      const r = RB.answer(o.ref, y); b.offerDone = true; setState(s, "FOLLOW_UP"); s.done = true;
      log(s, y ? "offer_accepted" : "offer_refused", { ref: o.ref, ok: r.ok });
      if (y && r.ok && r.booked) { s.p.requests.push(`${o.kind === "waitlist" ? "Booked" : "Moved to"} ${r.slot} (ID ${r.appt.id})`);
        return ok(s, `Done. Your appointment is now with ${r.slot}. The appointment ID is ${r.appt.id}. You will get a message with the details. Goodbye.`); }
      if (y) return ok(s, o.kind === "waitlist" ? "I am sorry, that time is no longer kept for you. You are still on the waiting list, and we will call you when another time becomes free. Goodbye."
        : "I am sorry, that time is no longer free. A staff member from the hospital will call you to find a new time. Goodbye.");
      return ok(s, o.kind === "waitlist" ? "Okay, I have not booked it. You are still on the waiting list. Goodbye." : "Okay, I have not changed anything. A staff member from the hospital will call you to find a better time. Goodbye.");
    }
    case "attend": case "attendNo": {            // "Are you coming?" One "no" cancels nothing: the caller then chooses another day or cancelling
      const id = b.appt.id, gone = () => { setState(s, "FOLLOW_UP"); s.done = true; return ok(s, "This appointment has already changed. If you need anything else, please call us. Goodbye."); };
      const notComing = /\b(not|can'?t|cannot|won'?t|unable to|never) (be )?(coming|come|make it|able|attend|reach)\b|\bcancel/.test(low);
      const no = notComing || (NO.test(low) && !YES.test(low)), coming = !notComing && !NO.test(low) && (YES.test(low) || /\b(coming|will come|on (my|the) way|be there|late)\b/.test(low));
      if ((s.step === "attend" && /^\s*1\b/.test(low)) || coming) {
        const late = /\blate\b/.test(low), r = AT.answer(id, "yes", "call", { late }); if (!r.ok) return gone();
        setState(s, "FOLLOW_UP"); s.done = true; s.p.requests.push(`Coming: ${apptText(b.appt)}`);
        return ok(s, `Thank you. ${late ? "I have told the staff that you may be late." : "We will see you then."} Please bring your old reports. Goodbye.`);
      }
      if (s.step === "attend") {
        if (!/^\s*2\b/.test(low) && !no) return fail(s, "Sorry, I did not catch that. " + ATTEND_ASK(b.appt));
        if (!AT.answer(id, "no", "call").ok) return gone();
        s.step = "attendNo"; return ok(s, "Okay, thank you for telling me. Would you like another day? Press 1 to choose another day, or 2 to cancel the appointment.");
      }
      if (/^\s*2\b|\bcancel/.test(low)) {
        if (!AT.answer(id, "cancel", "call").ok) return gone();
        setState(s, "FOLLOW_UP"); s.done = true; const say = `Your appointment with ${apptText(b.appt)} is cancelled.`; s.p.requests.push("Cancelled " + apptText(b.appt)); s.p.notes.push(say);
        return ok(s, `${say}${["paid", "claimed"].includes(b.appt.pay) ? " For the money you paid, please ask at the registration counter." : ""} You can call us any time to book again. Goodbye.`);
      }
      if (/^\s*1\b|another|\bday\b|re-?schedul|change|postpone|later|tomorrow/.test(low)) { b.kind = "reschedule"; setState(s, "RESCHEDULE"); return ok(s, chooseAppt(s, b.appt)); }
      return fail(s, "Press 1 to choose another day, or 2 to cancel the appointment.");
    }
    case "remindChoice": {                       // outbound reminder call: 1 confirm, 2 reschedule, 3 cancel
      if (/^\s*1\b|\b(confirm|yes|coming|will come|okay)\b/.test(low)) { H.confirm_appointment({ id: b.appt.id }); log(s, "appointment_confirmed", { appt: b.appt.id }); s.p.requests.push(`Confirmed ${apptText(b.appt)}`); setState(s, "FOLLOW_UP"); s.done = true; return ok(s, `Thank you ${s.p.name}. The appointment is confirmed. Please arrive 15 minutes early. Goodbye.`); }
      if (/^\s*2\b|re-?schedul|change|postpone/.test(low)) { b.kind = "reschedule"; setState(s, "RESCHEDULE"); return ok(s, chooseAppt(s, b.appt)); }
      if (/^\s*3\b|cancel|not coming|can'?t come/.test(low)) { b.kind = "cancel"; setState(s, "CANCEL"); return ok(s, chooseAppt(s, b.appt)); }
      return fail(s, "Please press 1 to confirm, 2 to reschedule, or 3 to cancel.");
    }
    case "pick": {
      const i = /\b(first|1st|one)\b/.test(low) ? 0 : /\b(second|2nd|two)\b/.test(low) ? 1 : /\b(third|3rd|three)\b/.test(low) ? 2 : -1;
      if (!b.appts[i]) return fail(s, "Please say first or second.");
      return chooseAppt(s, b.appts[i]);
    }
    case "forgetConfirm": return NO.test(low) ? more(s, "Alright, nothing was deleted.") : YES.test(low) ? doForget(s) : fail(s, "Please say yes to delete everything, or no to keep it.");
    case "cancelConfirm": {
      if (NO.test(low)) return more(s, "Alright, I have kept your appointment as it is.");
      if (YES.test(low) || /cancel|remove|delete/.test(low)) { const r = tool(s, "cancel_appointment", { id: b.appt.id }); s.p.requests.push(`Cancelled ${apptText(r.appt)} (ID ${r.appt.id})`); unschedule(r.appt.id); return more(s, "Your appointment has been cancelled." + (["paid", "claimed"].includes(r.appt.pay) ? " For the money you paid, please ask at the registration counter." : "")); }
      return fail(s, "Please say yes to cancel, or no to keep it.");
    }
  }
  return fail(s, "Sorry, I did not understand. " + HELP);
}

// One spoken word often comes back from speech-to-text as something else (heard in real tests): "sanje" (evening) as "Sanjay", "the first one" as "Firstly".
// Only while booking, where a name is not expected.
const MISHEARD = [[/\bsan(jay|je|jeh|ja|jey)\b/g, "evening"], [/\b(belagge|belige|beligge)\b/g, "morning"], [/\bmadhyahna\b/g, "afternoon"], [/\b(naale|nale)\b/g, "tomorrow"], [/\bfirstly\b/g, "first"], [/\bsecondly\b/g, "second"], [/\bthirdly\b/g, "third"]];
function handleInner(s, said, raw) {
  const t = said.trim(); let low = t.toLowerCase();
  if (s.state === "ESCALATED") {
    if (s.urgency !== "HIGH") {                        // waiting for a call back, and now an emergency: raise it to HIGH
      const all = [low, (raw || "").toLowerCase()], now = safetyCheck(all), sos = all.map(x => x.match(SOS_NOW)).find(Boolean);
      if (now && !now.past && now.urgency === "HIGH") { log(s, "red_flag", now); return escalate(s, "HIGH", `${now.label}: "${now.matched}"`, now.suicide ? SUICIDE_MSG : EMERGENCY_MSG); }
      if (sos) return escalate(s, "HIGH", `Caller asked for emergency help while waiting for staff: "${sos[0]}"`, EMERGENCY_MSG);
    }
    if (s.step === "landmark" && t) { s.landmark = t; s.step = "waiting"; log(s, "landmark", { said: t }); return "Thank you, I have told the staff where you are. They have been alerted. Please stay on the line."; }
    return s.handoff?.acceptedBy ? `${s.handoff.acceptedBy} from our staff has your details and will call you back.` : "Our staff have been alerted. Please keep your phone with you.";
  }
  const rf = safetyCheck([low, (raw || "").toLowerCase()]);            // safety first: before ANY other logic
  if (s.step === "safetyCheck") return safetyAnswer(s, rf, low);        // answer to "Is this happening right now?"
  if (rf && rf.past && !s.skipPast) return askSafety(s, rf, said, raw);  // "my heart attack last year": ask, never assume
  if (rf && !rf.past) { log(s, "red_flag", rf); return escalate(s, rf.urgency, `${rf.label}: "${rf.matched}"`, rf.suicide ? SUICIDE_MSG : EMERGENCY_MSG); }
  const kw = [low, (raw || "").toLowerCase()].map(x => x.match(SOS_NOW)).find(Boolean);   // "emergency", "ambulance", "bachao"... at ANY step of the call
  if (kw) return escalate(s, "HIGH", `Caller asked for emergency help during the call: "${kw[0]}"`, EMERGENCY_MSG);
  if (/don'?t understand|do not understand|didn'?t understand|samajh nahi|what do you mean|say (that )?again|repeat that/.test(low) && ++s.confused >= 3)
    return escalate(s, "MEDIUM", "Repeated confusion / 'I don't understand' loop", "I am sorry for the confusion. Let me connect you to a staff member who can help you. Please stay on the line.");

  if ([low, (raw || "").toLowerCase()].some(x => /\b(talk|speak|connect|transfer)\b.{0,25}\b(human|person|staff|agent|operator|receptionist|someone)\b|\breal person\b|\bhuman\b|\boperator\b|इंसान से|स्टाफ से|कर्मचारी से|ಸಿಬ್ಬಂದಿ/.test(x)))
    return escalate(s, "MEDIUM", "Caller asked for a human", "Of course. I have asked a staff member to call you back. Please keep your phone with you.");
  if (s.step === "offerStaff") {
    if (YES.test(low)) return escalate(s, "MEDIUM", "Caller asked for staff after repeated misunderstanding", "Certainly. I have asked a staff member to call you back. Please keep your phone with you.");
    s.step = s.prevStep; s.fails = 0; return "Okay, let us try again. " + s.lastAsk;
  }
  if (s.state === "IDENTIFY" && s.step === "name") {
    const a = info(s, low), { name, rest } = nameIn(t), ack = remember(s, rest);
    if (a && !name) { s.p.notes.push(a); return ok(s, a + " May I have your name?"); }   // many callers ask "how much?" before anything else
    if (!name && ack) return ok(s, ack + " First, may I have your name?");
    if (!name) return fail(s, "Sorry, I did not catch your name. Could you say it again?");
    s.p.name = name; s.step = "ptype"; return ok(s, `Thank you ${name}. ${ack ? ack + " " : ""}${ASK_PTYPE}`);
  }
  if (["doctor", "date", "slot", "confirm", "rescheduleConfirm", "pick"].includes(s.step)) for (const [re, w] of MISHEARD) low = low.replace(re, w);
  if (s.step === "date" && /^\W*(along )?with\W*$/.test(low)) low = "tomorrow";      // the single word "naale" really comes back as "Along with"; the date is read back before booking
  if (s.state === "IDENTIFY" && s.step === "ptype") {
    const ack = remember(s, t);                    // "I want an appointment for knee pain" instead of an answer: keep it, and only a clear "new" or "visited" counts as the answer
    let k = ack ? (/\b(new patient|first time|never (been|come|came|visited)|hosa)\b/.test(low) ? "new" : /\b(returning|visited|(came|come|been) (here |to you )?before|old patient|existing patient|haleya)\b/.test(low) ? "returning" : null) : /\b(came|come|been|visited|was) (to you |to the hospital |here )?(first|before|earlier|already)\b/.test(low) && !/\b(not|never|n'?t|time)\b/.test(low) ? "returning"   // "I have come before" is often translated as "I came first"
      : /\b(new|first|never|not|hosa)\b/.test(low) ? "new" : /\b(return|returning|old|before|already|existing|visited|again|yes|haleya)\b/.test(low) ? "returning" : null;
    let note = "";
    if (!k) { if (++s.ptypeTries < 2) { s.failed = !ack; return ack ? `${ack} ${ASK_PTYPE}` : "Please say new patient, or returning patient."; } k = "new"; note = "That is fine, I will note you as a new patient. "; }
    s.p.patientType = k;
    if (k === "new" && !s.family) { s.step = "family"; return ok(s, note + "Welcome. " + ASK_FAMILY); }
    return toIntent(s, note + "Welcome.");
  }
  if (s.state === "IDENTIFY" && (s.step === "family" || s.step === "familyConfirm")) return familyStep(s, t, low);
  if (["confirm", "rescheduleConfirm", "cancelConfirm", "forgetConfirm"].includes(s.step) && /^\W*[12]\W*$/.test(low)) return step(s, low.includes("1") ? "yes" : "no");   // keypad: 1 = yes, 2 = no
  if (s.step === "otp") return otpStep(s, low);
  if (s.step === "payAsk") return payStep(s, low);
  keepDetails(s, low);
  if (s.step === "problem") { s.b.problemText = t; return step(s, low); }   // describing symptoms here is expected, not a request for medical advice
  if (/\b(bye|goodbye|good bye)\b/.test(low)) return end(s);
  if (ADVICE.test(low)) return ok(s, "I am an AI assistant, so I cannot give medical advice or suggest medicines. I can book you an appointment with a doctor, or connect you to a staff member. What would you like?");
  if (["dept", "doctor", "date", "slot", "confirm", "rescheduleConfirm"].includes(s.step)) {   // "how much is the fee?" mid-booking: answer, then ask the same question again
    const a = timeOf(low) == null && !dateIn(low) && !docOf(low) && info(s, low);
    if (a) { s.b.q ||= [...(s.transcript || [])].reverse().find(x => x.who === "ai")?.text || ""; s.p.notes.push(a); return ok(s, a + " Now, back to your booking. " + s.b.q); }
    s.b.q = null;
  }
  if (s.step === "forgetConfirm") return step(s, low);
  if (s.state !== "IDENTIFY" && FORGET.test(low)) return startIntent(s, "forget", low);
  if (/never ?mind|start over|go back|forget it/.test(low)) { s.step = "intent"; s.b = {}; setState(s, "INTENT"); return ok(s, "No problem. " + HELP); }

  const books = /\b(want|need|like|have|wish) to book\b|\bbook (an?|my|the|me an?) (\w+ )?(appointment|doctor)/.test(low) && !/re-?schedul|cancel/.test(low);      // "I want to book, which doctors are available?" is a booking, not a question about timings
  const hit = books ? INTENTS.find(x => x[0] === "book") : INTENTS.find(([, , re]) => re.test(low));
  if (s.step === "intent" || s.step === "more") {
    if (!books) { const p = symptomDept(low) && !caregiverOf(low) && prefill(low).problem; if (p) s.p.heard = p; }      // "which doctor is there for skin rash?" ... "okay, book it": the problem is known   // "is it free with Ayushman?", "how much is the fee?", "where is the hospital?": answered from the hospital's own list
    const a = !caregiverOf(low) && info(s, low); if (a) return more(s, a);
  }
  if ((s.step === "intent" || s.step === "more") && !hit && caregiverOf(low)) {   // "my mother has knee pain": that is a booking for her
    s.p.intent = "book"; setState(s, "BOOKING"); s.b = { problemText: t }; s.step = "problem"; return step(s, low);
  }
  if ((s.step === "intent" || s.step === "more") && !hit && symptomDept(low) && !BYE.test(low)) {   // "my knee is paining": telling us the problem is asking for a doctor
    s.p.intent = "book"; setState(s, "BOOKING"); s.b = { problemText: t, pre: prefill(low) }; s.step = "problem"; const r = step(s, low);
    if (low.split(/\s+/).length > 8) s.failed = true;   // a long sentence may hold more (a doctor, a time in odd words): the LLM may read it too, and this answer stays if it cannot
    return r;
  }
  if (["dept", "doctor", "date", "infoDept", "prepDept", "pick"].includes(s.step) && hit && hit[0] !== "book" && /re-?schedul|cancel|queue|token|timing|preparation/.test(low)) return ok(s, startIntent(s, hit[0], low));   // caller changed their mind mid-flow
  if ((s.step === "intent" || s.step === "more") && /^\s*(an |the )?appointments?\s*[.!?]?\s*$/.test(low)) return ok(s, "Would you like to book a new appointment, reschedule one, or cancel one?");
  if (s.step === "more") { if (!hit && BYE.test(low)) return end(s); if (!hit && YES.test(low)) return ok(s, "Of course. How can I help you? " + HELP); if (!hit) return fail(s, "Sorry, I did not understand. " + HELP); }
  if (s.step === "intent" || s.step === "more") return hit ? ok(s, startIntent(s, hit[0], low)) : fail(s, "Sorry, I did not understand. " + HELP);
  return step(s, low);
}

// ---------- What the caller asked for before we knew their name ----------
// People say "I want to book an appointment for knee pain" at the first question, whatever it was. It is kept (s.early), said back, and used as soon as the name is known.
export const ASK_PTYPE = "Are you a new patient, or have you visited us before?";
const FILLER = /^\s*(?:(?:yeah|yes|yep|hello|hi|hey|ok|okay|sure|uh|um|hmm|so|actually|sir|madam|namaste|namaskara|good (?:morning|afternoon|evening)|thank you(?: (?:so|very) much)?|thanks)\b[\s,.!]*)+/i;
const SENTENCE = /^(i|i'm|i've|we|my|can|could|please|is|are|do|does|did|what|which|when|where|how|who|why|there|he|she|the|want|need|book|for|tell|give)\b/i;
const requestIn = low => { const hit = INTENTS.find(([, , re]) => re.test(low)), d = symptomDept(low), long = low.trim().split(/\s+/).length > 2; return hit || (d && (d !== "Pediatrics" || long)) || (long && caregiverOf(low)); };   // "Baby" and "Baby Rani" are names, not a child's illness
export const isRequest = text => !!requestIn(String(text || "").replace(FILLER, "").toLowerCase());
export function remember(s, text) {                // -> what to say back, or null when nothing was asked
  const t = String(text || "").replace(FILLER, "").trim(), low = t.toLowerCase(); if (!t || !requestIn(low)) return null;
  if (!String(s.early || "").toLowerCase().includes(low)) s.early = [s.early, t].filter(Boolean).join(". ").slice(-400);
  const all = s.early.toLowerCase(), key = INTENTS.find(([, , re]) => re.test(all))?.[0], pr = prefill(all).problem?.replace(/^(i have|i've|i am having|i'm having|having|i got)( got)? (an? |some )?/i, "");
  if (!/\bbook|appointment/.test(all) && key && key !== "book") return "Okay, I will help you with that.";
  if (key === "reschedule") return "Okay, I will help you change your appointment.";
  if (key === "cancel") return "Okay, I will help you cancel your appointment.";
  return pr && pr.split(/\s+/).length <= 4 && !/^(my|i|he|she|we|our|his|her)\b/i.test(pr) ? `Okay, an appointment for ${pr.toLowerCase()}.` : "Okay, I will help you book an appointment.";
}
function nameIn(t) {                               // "My name is Ramesh, I want to book..." -> the name, and the rest of the sentence
  t = t.replace(FILLER, "").trim(); const word = "[\\p{L}'-]+", more = "(?:\\s+(?!I\\b)\\p{Lu}[\\p{L}'-]*){0,2}";
  const m = t.match(new RegExp(`(?:\\b[Mm]y name(?: is|'s)|\\b[Nn]ame is|\\b[Mm]yself|\\b[Cc]all me)\\s+(${word}${more})`, "u")) || t.match(new RegExp(`\\b(?:I am|I'm|i am|i'm|[Tt]his is|[Ii]t is|[Ii]t's)\\s+(\\p{Lu}[\\p{L}'-]*${more})`, "u"));
  if (m && requestIn(t.toLowerCase()) && !requestIn(m[1].toLowerCase())) return { name: m[1], rest: (t.slice(0, m.index) + " " + t.slice(m.index + m[0].length)).replace(/^[\s,.]*(and\b)?[\s,.]*/i, "") };
  if (requestIn(t.toLowerCase())) {                // "Ramesh, I want to book an appointment"
    const c = t.match(/^([^,.]+)[,.]\s*(\S.*)$/); return c && c[1].split(/\s+/).length <= 3 && !SENTENCE.test(c[1]) && !requestIn(c[1].toLowerCase()) ? { name: c[1].trim(), rest: c[2] } : { name: "", rest: t };
  }
  const x = t.replace(/^(my name is|my name's|myself|i am|i'm|this is|it is|it's|name is|call me)\s+/i, "").replace(/[^\p{L}\s'-]/gu, "").trim().split(/\s+/);
  return { name: x.length > 3 && SENTENCE.test(x[0]) ? "" : x.slice(0, 3).join(" "), rest: "" };       // a whole sentence is not a name
}
const toIntent = (s, say) => {
  setState(s, "INTENT"); s.step = "intent"; s.b = {}; const early = s.early; s.early = null;
  if (early) { const past = s.skipPast; s.skipPast = true; const r = handleInner(s, early); s.skipPast = past; if (!s.failed || s.step !== "intent") { s.failed = false; return [say, r].filter(Boolean).join(" "); } s.failed = false; }      // it was checked for danger when it was said
  return ok(s, [say, "How can I help you today?", HELP].filter(Boolean).join(" "));
};
function familyStep(s, t, low) {
  const b = s.b, spaced = n => n.slice(3).split("").join(" ");
  if (s.step === "familyConfirm") {
    if (YES.test(low) && !/\b(no|not)\b/.test(low)) {
      s.family = b.family; H.set_family({ phone: s.phone, family: s.family, name: s.p.name }); log(s, "family_saved", { ending: s.family.slice(-4) });
      return toIntent(s, "Thank you, I have saved it. We will inform them only in an emergency.");
    }
    if (NO.test(low)) { s.step = "family"; return "Please say the number again, or say skip."; }
    return `Is ${spaced(b.family)} right? Please say yes or no.`;
  }
  const ph = phoneFrom(t);
  if (ph && ph === s.phone) return "That is your own number. Please tell me a family member's number, or say skip.";
  const hit = INTENTS.find(([, , re]) => re.test(low));
  if (!ph && !/\d{3}/.test(low) && (symptomDept(low) || caregiverOf(low) || (hit && hit[0] !== "cancel"))) {   // they went straight to their problem: help with that, do not insist on a number
    s.early = [s.early, t].filter(Boolean).join(". "); return toIntent(s, "");
  }
  if (ph) { b.family = ph; s.step = "familyConfirm"; return ok(s, `I heard ${spaced(ph)}. Is that right?`); }
  if (/\b(no|nope|skip|later|nobody|no one|not now|don'?t have|none)\b/.test(low) || (b.familyTries = (b.familyTries || 0) + 1) >= 2) return toIntent(s, "That is fine.");
  return "Sorry, I could not catch a 10-digit mobile number. Please say it again, or say skip.";
}
export function handoff(s) {
  const said = (s.transcript || []).filter(x => x.who === "caller").slice(-2).map(x => x.text).join(" / ");
  return { id: "H" + Date.now().toString(36), call: s.id, name: s.p.name || "Unknown", lang: s.lang, urgency: s.urgency || "MEDIUM", reason: s.reason || "Unspecified",
    summary: `${s.p.name || "Caller (name not given)"}, ${s.p.patientType || "unknown type"} patient, language ${s.lang}, phone ending ${String(s.phone).slice(-4)}.\nCall topic: ${s.p.intent || "not stated yet"}. ${s.p.requests.join("; ")}\nLast said: "${said}"`,
    ts: new Date().toISOString(), handled: false, transcript: (s.transcript || []).slice(-10) };
}

// ---------- LLM understanding (llm.js): the form it fills becomes a plain phrase these rules already handle ----------
// Steps where it may help. Never: names, phone numbers, the health problem, the landmark (taken word for word).
export const LLM_STEPS = new Set(["intent", "more", "ptype", "dept", "infoDept", "prepDept", "doctor", "date", "slot", "confirm", "rescheduleConfirm", "cancelConfirm", "pick", "offerStaff", "remindChoice", "attend", "attendNo"]);
export const llmContext = s => ({ step: s.step, asked: [...(s.transcript || [])].reverse().find(x => x.who === "ai")?.text || "", offered: s.step === "slot" ? shown(s.b).map(H.fmtTime) : undefined });
export const logUnderstanding = (s, d) => log(s, "understanding", d);
const INFO_Q = { ayushman: "is it free with ayushman card", fees: "how much is the consultation fee", documents: "what documents should I bring", location: "where is the hospital",
  hours: "is the hospital open on sunday", pharmacy: "where is the pharmacy", lab: "where is the lab", facilities: "is a wheelchair available" };
const dateWords = d => { const x = new Date(d + "T00:00:00"); return `${x.getDate()} ${MON[x.getMonth()]}`; };
const timeWords = t => { const [h, m] = t.split(":").map(Number); return `${(h + 11) % 12 + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
export function canonical(s, u) {                 // u = validated form from llm.js -> phrase, or null when it does not fit this step
  const yesNo = u.intent === "yes" ? "yes" : u.intent === "no" ? "no" : null;
  switch (s.step) {
    case "intent": case "more": {
      if (u.intent === "info" && u.info_topic) return INFO_Q[u.info_topic];
      if (u.intent === "timings") return "doctor timings" + (u.doctor ? " for " + u.doctor : u.department ? " in " + u.department : "");
      if (u.intent === "prep") return "visit preparation" + (u.department ? " for " + u.department : "");
      if (u.intent === "book") return ["book an appointment", u.doctor ? "with " + u.doctor : u.department ? "in " + u.department : "", u.date ? "on " + dateWords(u.date) : "",
        u.time ? "at " + timeWords(u.time) : u.time_after ? "after " + timeWords(u.time_after) : u.time_before ? "before " + timeWords(u.time_before) : u.time_pref || "", u.problem ? "for " + u.problem.toLowerCase() : ""].filter(Boolean).join(" ");
      const m = { reschedule: "reschedule my appointment", cancel: "cancel my appointment", queue: "queue status", human: "talk to a human", bye: "bye", no: s.step === "more" ? "no" : null, yes: s.step === "more" ? "yes" : null }[u.intent];
      return m || null;
    }
    case "ptype": return u.patient_type === "new" ? "new patient" : u.patient_type === "returning" ? "returning patient" : null;
    case "dept": case "infoDept": case "prepDept": case "doctor": return u.doctor || u.department || null;
    case "date": return u.date ? dateWords(u.date) : null;
    case "slot": return u.date && u.correction === "date" ? "on " + dateWords(u.date) : u.time ? timeWords(u.time) : u.time_after ? "after " + timeWords(u.time_after) : u.time_before ? "before " + timeWords(u.time_before)
      : u.time_pref ? (u.time_pref === "morning" || u.time_pref === "afternoon" || u.time_pref === "evening" ? "in the " + u.time_pref : u.time_pref) : u.choice ? ["first", "second", "third"][u.choice - 1] || null : null;
    case "pick": return u.choice ? ["first", "second", "third", "fourth"][u.choice - 1] : null;
    case "confirm": case "rescheduleConfirm":         // "no, make it 12 PM": only the corrected detail
      if (u.correction === "time" && u.time) return "no, make it " + timeWords(u.time);
      if (u.correction === "date" && u.date) return "no, make it " + dateWords(u.date);
      if (u.correction === "doctor" && u.doctor) return "no, make it " + u.doctor;
      return yesNo;
    case "cancelConfirm": case "offerStaff": return yesNo;
    case "attend": return u.intent === "yes" ? "1" : ["no", "cancel", "reschedule"].includes(u.intent) ? "2" : null;
    case "attendNo": return u.intent === "reschedule" ? "1" : u.intent === "cancel" ? "2" : null;
    case "remindChoice": return u.intent === "yes" ? "1" : u.intent === "reschedule" ? "2" : u.intent === "cancel" ? "3" : null;
  }
  return null;
}

// ---------- Past events and unsure cases: one safety question. Only a clear "no" continues the call; anything else alerts staff. ----------
export const SAFETY_ASK = "I want to make sure you are safe. Is this happening right now? Please say yes or no.";
export function askSafety(s, rf, said, raw, prevAsk) {
  s.safety = { rf, prevStep: s.step, prevState: s.state, text: said, raw, prevAsk: prevAsk || [...(s.transcript || [])].reverse().find(x => x.who === "ai")?.text };
  s.step = "safetyCheck"; log(s, "safety_question", { rule: rf.id, matched: rf.matched }); return SAFETY_ASK;
}
export function menuPast(s, rf, hello) { setState(s, "IDENTIFY"); s.step = "name"; return askSafety(s, rf, null, null, greetText(hello)); }   // said at the main menu
const CLEAR_NO = /^\W*(no|nope|nah|not now|no[, ]+(it is|it'?s|it was|that was|not)\b.*|it is not|it'?s not|not happening( now)?|it was (in the past|before|long ago|last \w+)|that was (last \w+|years ago|long ago|before)|nahi|nahin|illa|ಇಲ್ಲ|नहीं)\W*$/;
function safetyAnswer(s, rf, low) {
  const q = s.safety;
  if (rf && !rf.past) { s.safety = null; log(s, "red_flag", rf); return escalate(s, rf.urgency, `${rf.label}: "${rf.matched}"`, rf.suicide ? SUICIDE_MSG : EMERGENCY_MSG); }
  if (CLEAR_NO.test(low) && !/\b(yes|yeah|now|right now|still|again|currently)\b/.test(low.replace(/^\W*no\b/, "").replace(/not happening( right)? now|not now/, ""))) {
    s.safety = null; s.step = q.prevStep; setState(s, q.prevState); log(s, "safety_cleared", { rule: q.rf.id }); s.clearedAt = s.transcript?.length || 0;   // what was said before is settled: the LLM check does not bring it up again
    if (!q.text) return ok(s, "Thank you, I am glad you are safe. " + (q.prevAsk || HELP));
    s.skipPast = true; const r = handleInner(s, q.text, q.raw); s.skipPast = false;      // now handle what they first said, as a past event
    return "Thank you, I am glad you are safe. " + r;
  }
  s.safety = null;
  return escalate(s, "HIGH", `${q.rf.label}: "${q.rf.matched}" (asked if it is happening now; no clear no)`, EMERGENCY_MSG);
}
export const LLM_ASK = "I want to make sure you are safe. Is this an emergency, is someone in danger right now? Please say yes or no.";
const aiReason = data => `Possible emergency (AI check)${data?.kind ? ", " + KINDS[data.kind] : ""}`;
export function llmAlarm(s, said, raw, sure, data) {         // the LLM may only RAISE an alert: sure -> staff now; unsure -> one safety question
  const rf = { id: "llm", label: aiReason(data), urgency: "HIGH", matched: data?.words || String(said).slice(0, 80) };
  note(s, "caller", said); log(s, "llm_alarm", { sure, kind: data?.kind });
  const r = sure ? escalate(s, "HIGH", `${rf.label}: "${rf.matched}"`, data?.kind === "self_harm" ? SUICIDE_MSG : EMERGENCY_MSG) : (askSafety(s, rf, said, raw), LLM_ASK);   // after a clear no, what they said is handled normally
  note(s, "ai", r); return r;
}
// The check's answer -> "now" (alert staff), "unsure" (ask one question) or null. After a clear "no" the question is not asked again, but "now" still counts.
export const alarmLevel = (s, d) => d.emergency === "now" && (d.confidence ?? 1) >= 0.8 ? "now" : d.emergency !== "no" && s.state !== "ESCALATED" && s.clearedAt == null && !s.done ? "unsure" : null;
export const triageContext = s => ({ step: s.step, name: s.p.name, asked: [...(s.transcript || [])].reverse().find(x => x.who === "ai")?.text || "",
  earlier: (s.transcript || []).slice(s.clearedAt || 0).filter(x => x.who === "caller" && !/^\[/.test(x.text)).map(x => x.text).slice(-3) });
export function lateAlarm(s, said, d) {                // the check finished after the rules had answered: -> what to say now, or null
  if (s.urgency === "HIGH" || s.takeover) return null;
  const level = alarmLevel(s, d); if (!level || (level === "unsure" && s.step === "safetyCheck")) return null;
  const rf = { id: "llm", label: aiReason(d), urgency: "HIGH", matched: d.words || String(said).slice(0, 80) }; log(s, "llm_alarm", { sure: level === "now", kind: d.kind, late: true });
  const r = level === "now" ? escalate(s, "HIGH", `${rf.label}: "${rf.matched}"`, d.kind === "self_harm" ? SUICIDE_MSG : EMERGENCY_MSG) : (askSafety(s, rf, null, null), LLM_ASK);   // after a no, the last question is asked again
  note(s, "ai", r); return r;
}
export function menuAlarm(s, heard, d) {               // at the menu or language question, before any language is known -> { say } or { past }
  const level = alarmLevel(s, d); if (!level) return null;
  const rf = { id: "llm", label: aiReason(d), urgency: "HIGH", matched: d.words || String(heard).slice(0, 80) }; note(s, "caller", heard); log(s, "llm_alarm", { sure: level === "now", kind: d.kind, menu: true });
  return level === "now" ? escalate(s, "HIGH", `${rf.label} (said at main menu): "${rf.matched}"`, d.kind === "self_harm" ? SUICIDE_MSG : EMERGENCY_MSG) : { past: rf };
}

// ---------- Changing language during the call: "speak in Hindi", "Kannada please" ----------
export const LANG_NAMES = { "kn-IN": "Kannada", "hi-IN": "Hindi", "en-IN": "English", "ta-IN": "Tamil", "te-IN": "Telugu", "ml-IN": "Malayalam", "mr-IN": "Marathi", "bn-IN": "Bengali", "gu-IN": "Gujarati", "pa-IN": "Punjabi" };
const LN = "kannada|hindi|english|tamil|telugu|malayalam|marathi|bengali|bangla|gujarati|punjabi";
const SWITCH = new RegExp(`\\b(speak|talk|switch|change|continue|reply|answer|tell me|say it)\\b[^.?!]{0,25}?\\b(${LN})\\b|^\\W*(in |only )?(${LN})(\\s+(please|only|language))*\\W*$`, "i");
export function langSwitch(text) {               // -> language code, or null
  const m = String(text || "").match(SWITCH); if (!m) return null;
  const n = (m[2] || m[4]).toLowerCase().replace("bangla", "bengali");
  return Object.keys(LANG_NAMES).find(c => LANG_NAMES[c].toLowerCase() === n) || null;
}
export const lastAiText = s => [...(s.transcript || [])].reverse().find(x => x.who === "ai")?.text || "How can I help you today?";

// ---------- SMS code before existing bookings are shown or changed (server.js sends it) ----------
function otpStep(s, low) {
  const o = s.otp, f = s.otpFor;
  if (/\b(send|resend)\b.*\b(again|code|new)\b|\bresend\b|didn'?t get|did not get|no code/.test(low)) { s.otpNeeded = true; return "I have sent a new code. Please say or type it."; }
  if (!o || Date.now() > o.exp) { s.otpNeeded = true; return "That code has expired, so I have sent a new one. Please say or type it."; }
  const said = numWords(low).replace(/\b(zero|oh)\b/g, "0").replace(/\D/g, "");
  if (said && said === o.code) {
    s.verified = true; s.otp = null; s.otpFor = null; log(s, "otp_verified", {});
    return "Thank you, your number is verified. " + startIntent(s, f.key, f.low);
  }
  if (++o.tries < 3) return "That code is not right. Please say or type the 4 digit code from the SMS.";
  s.otp = null; s.otpFor = null; setState(s, "INTENT"); s.step = "intent"; log(s, "otp_failed", {});
  return ok(s, "I could not verify the code, so for your privacy I cannot open your bookings. I can book a new appointment, or ask a staff member to call you. What would you like?");
}
