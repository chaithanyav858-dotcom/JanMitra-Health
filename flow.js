// Janmitra Health: per-call state machine + receptionist dialogue. All text is English; server.js translates it.
import * as H from "./hospital.js";
import { check as safetyCheck } from "./safety.js";
export const STATES = ["GREETING", "IDENTIFY", "INTENT", "BOOKING", "RESCHEDULE", "CANCEL", "INFO", "ESCALATED", "FOLLOW_UP", "ENDED"];
export const audit = []; let sink = null; export const setAuditSink = fn => { sink = fn; };                                   // every tool call / state change (shown on supervisor page in Phase 4)
const log = (s, type, detail) => { const e = { ts: new Date().toISOString(), call: s.id, name: s.p?.name, type, detail }; audit.push(e); sink?.(e); console.log("AUDIT", type, JSON.stringify(detail)); };
const tool = (s, name, args) => { const r = H[name](args); log(s, "tool:" + name, { args, ok: r.ok }); return r; };
const setState = (s, st) => { if (s.state !== st) log(s, "state", { from: s.state, to: st }); s.state = st; };

const INTENTS = [   // order matters: "appointment" appears in many phrases, so book is last
  ["reschedule", "RESCHEDULE", /re-?schedul|change .*(appointment|time|date|slot)|postpone|move .*appointment|another (day|time)/],
  ["cancel", "CANCEL", /cancel|call off|delete .*appointment|remove .*appointment/],
  ["queue", "INFO", /queue|token|waiting|wait time|my turn|how long|crowd/],
  ["prep", "INFO", /prepar|fasting|before (the |my )?(visit|appointment)|what .*(bring|carry)|instruction|documents/],
  ["timings", "INFO", /timing|opd|working hours|visiting hours|when .*(doctor|dr)|which days|doctor.*(available|come)/],
  ["book", "BOOKING", /book|appointment|schedul|see (a|the) doctor|consult|meet (a|the) doctor/]];
const DEPTS = [["General Medicine", /general|physician|medicine/], ["Cardiology", /cardio|heart/], ["Orthopedics", /ortho|bone|joint/], ["Pediatrics", /pediatric|paediatric|child|kids/],
  ["Gynecology", /gyn|women|obstetric|maternity/], ["Dermatology", /derma|skin/], ["ENT", /\bent\b|ear|nose|throat/]];
// The caller describes the problem in their own words; we pick the department, so nobody needs to know department names.
// Checked in order: a child's problem goes to Pediatrics even if it is a fever. Not a diagnosis: only a routing hint, and the caller can change it.
const SYMPTOMS = [["Pediatrics", /\b(child|baby|babies|kid|kids|infant|toddler)\b/], ["Gynecology", /pregnan|period|menstru|white discharge|\bpcod|\bpcos/],
  ["Cardiology", /heart|palpitat|blood pressure|\bbp\b|hypertension/], ["Orthopedics", /bone|joint|knee|back ?pain|backache|shoulder|neck pain|fracture|sprain|arthritis|spine|ankle|wrist|\bhip\b/],
  ["Dermatology", /skin|rash|itch|acne|pimple|hair ?fall|dandruff|eczema|psoriasis/], ["ENT", /\bear\b|ears|hearing|nose|sinus|throat|tonsil|nosebleed/],
  ["General Medicine", /fever|cold|cough|headache|stomach|vomit|diarr|loose motion|sugar|diabet|weak|tired|body ?pain|infection|check.?up|general/]];
const symptomDept = low => SYMPTOMS.find(([, re]) => re.test(low))?.[0];
const ASK_PROBLEM = "In a few words, what is the health problem? For example, fever, knee pain, or a skin rash.";
const ADVICE = /which (medicine|tablet)|what (medicine|tablet)|dosage|\bdose\b|should i take|can i take|prescri|diagnos|is it serious|symptom|what disease|do i have|home remedy|cure/;
const HELP = "You can book, reschedule or cancel an appointment, or ask about doctor timings, queue status, or visit preparation.";
const YES = /\b(yes|yeah|yep|sure|ok|okay|correct|confirm|go ahead|right|please do)\b/, NO = /\b(no|nope|not|don'?t|dont|keep)\b/;
const BYE = /\b(bye|goodbye|good bye|that'?s all|that is all|nothing else|no thank|thank you|thanks)\b|^\s*(no|nope|nothing)\s*[.!]?\s*$/;
const STATE_OF = { book: "BOOKING", reschedule: "RESCHEDULE", cancel: "CANCEL", queue: "INFO", prep: "INFO", timings: "INFO" };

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
export const WARM = ["Are you a new patient, or have you visited us before?", "In a few words, what is the health problem?", "For example, fever, knee pain, or a skin rash.", "Welcome.", "How can I help you today?", "You can book, reschedule or cancel an appointment, or ask about doctor timings, queue status, or visit preparation.",
  "Which department or doctor?", "We have General Medicine, Cardiology, Orthopedics, Pediatrics, Gynecology, Dermatology, ENT.", "Which date would you like to come in?", "Which time suits you?",
  "Is there anything else I can help you with?", "You will get a message with the details.", "Please arrive 15 minutes early.", "Take care.", "Goodbye.", "Which doctor would you like?"];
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
function unschedule(id) { for (let i = reminders.length - 1; i >= 0; i--) if (reminders[i].apptId === id && !reminders[i].sent) reminders.splice(i, 1); }
function schedule(s, a) {
  unschedule(a.id); const doc = H.doctors.find(d => d.id === a.doctorId).name, base = { phone: s.phone, lang: s.lang, name: s.p.name, apptId: a.id, sent: false };
  reminders.push({ ...base, type: "reminder", sendAt: startMs(a) - 864e5, text: `JanMitra Health reminder: your appointment is with ${apptText(a)}. Please arrive 15 minutes early and carry your ID and previous reports.` });
  reminders.push({ ...base, type: "call", sendAt: startMs(a) - 864e5 });   // AI reminder phone call (rings in the browser demo)
  reminders.push({ ...base, type: "followup", sendAt: startMs(a) + 3 * 36e5, text: `JanMitra Health: thank you for visiting ${doc}. We hope your visit went smoothly. If you have any questions, please call us, or book a follow-up visit. This is an automated message and not medical advice.` });
  log(s, "followup_scheduled", { appt: a.id });
}
export function startReminderCall(s, apptId) {      // the AI phones the patient: returns what it says first
  const a = H.get_appointment({ id: apptId }); s.dir = "outbound"; setState(s, "INTENT"); s.step = "remindChoice"; s.b = { appt: a }; s.p.patientType = "returning";
  log(s, "outbound_call", { appt: apptId });
  return `Hello ${s.p.name}, this is JanMitra Health, an AI assistant calling from the hospital. This is a reminder that you have an appointment with ${apptText(a)}. Please press 1 to confirm, 2 to reschedule, or 3 to cancel.`;
}
export const newSession = phone => ({ id: Math.random().toString(36).slice(2, 8), lang: null, phone, state: "GREETING", step: "name", p: { requests: [], notes: [] }, b: {}, fails: 0, confused: 0, ptypeTries: 0, done: false, rate: [], t0: Date.now() });
export function greet(s, hello) { setState(s, "IDENTIFY"); return `${hello}! I am JanMitra Health, an AI assistant for the hospital. I cannot give medical advice. May I have your name?`; }
const EMERGENCY_MSG = "I am very sorry to hear that. I am connecting you to a staff member right away. If this is an emergency, please call 112, your local emergency number, now, or ask someone nearby to help you.";
const SUICIDE_MSG = "I am really sorry you are feeling this way, and I am glad you told me. You are not alone. I am connecting you to a staff member right now. If you are in immediate danger, please call 112 or ask someone nearby to stay with you.";
const note = (s, who, text) => (s.transcript ||= []).push({ ts: new Date().toISOString(), who, text });
export function handle(s, said, raw) { note(s, "caller", said); const r = handleInner(s, said, raw); note(s, "ai", r); return r; }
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
const NO_ANSWER_MSG = "We could not hear you, so we are connecting you to a staff member. Please stay on the line. If a life is in danger, call 112 now.";
export function menuEmergency(s, texts) {      // at the language menu: caller said something urgent instead of picking a language (any language)
  const low = texts.filter(Boolean).map(x => x.toLowerCase());
  const rf = safetyCheck(low);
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
  s.lastAsk = say;
  if (++s.fails >= 2) { s.prevStep = s.step; s.step = "offerStaff"; return "I am sorry, I am having trouble understanding. Would you like me to connect you to a staff member? Please say yes or no."; }
  return say;
}
const end = s => { setState(s, "FOLLOW_UP"); s.done = true; return ok(s, `Thank you for calling JanMitra Health, ${s.p.name}. Take care. Goodbye.`); };
const deptOf = low => DEPTS.find(([, re]) => re.test(low))?.[0];
const docOf = (low, pool = H.doctors) => pool.find(d => d.name.toLowerCase().replace("dr. ", "").split(" ").some(w => w.length > 2 && low.includes(w)));
const apptText = a => `${H.doctors.find(d => d.id === a.doctorId).name} on ${H.fmtDate(a.date)} at ${H.fmtTime(a.time)}`;
const askDept = () => `Which department or doctor? We have ${H.list_departments().departments.join(", ")}.`;

function startIntent(s, key, low) {
  s.p.intent = key; setState(s, STATE_OF[key]); s.b = {};
  if (key === "queue") return queue(s);
  if (key === "cancel" || key === "reschedule") return pickAppt(s, key);
  if (key === "book") { s.b.trigger = low; s.step = "problem"; return ASK_PROBLEM; }   // the problem first: it picks the department and goes to the doctor in English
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
function offer(s) {
  const o = s.b.slots.slice(s.b.off, s.b.off + 3);
  if (!o.length) return "There are no more slots that day. Would you like another date?";
  s.b.offered = o; s.step = "slot";
  return `On ${H.fmtDate(s.b.date)}, ${s.b.doctor.name} has ${o.map(H.fmtTime).join(", ").replace(/, ([^,]*)$/, " and $1")} available. Which time suits you?`;
}

function step(s, low) {
  const b = s.b;
  switch (s.step) {
    case "problem": {                             // what is wrong, in the caller's words (already in English)
      const said = (b.problemText || low).trim();
      b.problem = /^(i )?(don'?t|do not) know|^no idea|^nothing\b/.test(low) ? "" : said.charAt(0).toUpperCase() + said.slice(1);
      s.p.problem = b.problem; log(s, "complaint", { said: b.problem });
      const text = (b.trigger || "") + " " + low, d = docOf(text), named = d?.dept || deptOf(text), dept = named || symptomDept(low);
      if (!dept) { s.step = "dept"; return ok(s, (b.problem ? "Thank you, I have noted that for the doctor. " : "") + askDept()); }
      s.step = "dept"; const next = step(s, (d ? d.name : dept).toLowerCase());
      return named ? next : `For that, the right department is ${dept}. ${next}`;
    }
    case "infoDept": case "prepDept": case "dept": {
      const d = docOf(low), dept = d?.dept || deptOf(low);
      if (!dept) return fail(s, askDept());
      if (s.step === "prepDept") return more(s, tool(s, "get_visit_instructions", { dept }).text);
      const docs = tool(s, "list_doctors", { dept }).doctors;
      if (s.step === "infoDept") return more(s, (d ? [d] : docs).map(x => H.doctor_timings(x) + ".").join(" "));
      if (d) { b.doctor = d; s.step = "date"; return `Certainly. ${d.name} in ${dept}. Which date would you like to come in?`; }
      if (docs.length === 1) { b.doctor = docs[0]; s.step = "date"; return `${dept} has ${docs[0].name}. Which date would you like to come in?`; }
      b.docs = docs; s.step = "doctor"; return `In ${dept} we have ${docs.map(x => x.name).join(" and ")}. Which doctor would you like?`;
    }
    case "doctor": {
      const d = docOf(low, b.docs) || (/\b(any|anyone|whoever|either|first)\b/.test(low) ? b.docs[0] : /\bsecond\b/.test(low) ? b.docs[1] : null);
      if (!d) return fail(s, `Please say ${b.docs.map(x => x.name).join(" or ")}.`);
      b.doctor = d; s.step = "date"; return ok(s, `${d.name}. Which date would you like to come in?`);
    }
    case "date": {
      const d = parseDate(low); if (!d) return fail(s, "Which date would you like? For example, tomorrow, or Monday.");
      const r = tool(s, "get_available_slots", { doctorId: b.doctor.id, date: H.dkey(d) });
      if (!r.ok) return ok(s, r.reason + " Which other date would you like?");
      b.date = H.dkey(d); b.slots = r.slots; b.off = 0; return ok(s, offer(s));
    }
    case "slot": {
      if (/\b(later|more|other|different)\b/.test(low)) { b.off += 3; return offer(s); }
      if (/\b(another|other) (day|date)\b|different (day|date)/.test(low)) { s.step = "date"; return "Sure. Which date would you like?"; }
      const t = pickSlot(low, b.offered); if (t == null) return fail(s, `Please say ${b.offered.map(H.fmtTime).join(", ").replace(/, ([^,]*)$/, " or $1")}.`);
      b.time = t;
      if (b.appt) {
        const r = tool(s, "reschedule_appointment", { id: b.appt.id, date: b.date, time: t });
        if (!r.ok) return ok(s, r.reason + " Please choose another time.");
        s.p.requests.push(`Rescheduled to ${apptText(r.appt)} (ID ${r.appt.id})`); schedule(s, r.appt);
        return more(s, `Done. Your appointment ${r.appt.id} is now with ${apptText(r.appt)}.`);
      }
      s.step = "confirm"; return ok(s, `Shall I confirm ${b.doctor.name} on ${H.fmtDate(b.date)} at ${H.fmtTime(t)} for ${s.p.name}? Please say yes or no.`);
    }
    case "confirm": {
      if (YES.test(low)) {
        const r = tool(s, "book_appointment", { name: s.p.name, phone: s.phone, doctorId: b.doctor.id, date: b.date, time: b.time, complaint: b.problem, lang: s.lang, ptype: s.p.patientType });
        if (!r.ok) { s.step = "date"; return r.reason + " Which date would you like?"; }
        s.p.requests.push(`Booked ${apptText(r.appt)} (ID ${r.appt.id})`); schedule(s, r.appt);
        return more(s, `Your appointment is confirmed with ${apptText(r.appt)}. Your appointment ID is ${r.appt.id}. You will get a message with the details. Please arrive 15 minutes early.`);
      }
      if (NO.test(low)) { s.step = "date"; return "No problem. Which date would you like instead?"; }
      return fail(s, "Please say yes to confirm, or no to change it.");
    }
    case "remindChoice": {                       // outbound reminder call: 1 confirm, 2 reschedule, 3 cancel
      if (/^\s*1\b|\b(confirm|yes|coming|will come|okay)\b/.test(low)) { H.confirm_appointment({ id: b.appt.id }); log(s, "appointment_confirmed", { appt: b.appt.id }); s.p.requests.push(`Confirmed ${apptText(b.appt)}`); setState(s, "FOLLOW_UP"); s.done = true; return ok(s, `Thank you ${s.p.name}. Your appointment is confirmed. Please arrive 15 minutes early. Goodbye.`); }
      if (/^\s*2\b|re-?schedul|change|postpone/.test(low)) { b.kind = "reschedule"; setState(s, "RESCHEDULE"); return ok(s, chooseAppt(s, b.appt)); }
      if (/^\s*3\b|cancel|not coming|can'?t come/.test(low)) { b.kind = "cancel"; setState(s, "CANCEL"); return ok(s, chooseAppt(s, b.appt)); }
      return fail(s, "Please press 1 to confirm, 2 to reschedule, or 3 to cancel.");
    }
    case "pick": {
      const i = /\b(first|1st|one)\b/.test(low) ? 0 : /\b(second|2nd|two)\b/.test(low) ? 1 : /\b(third|3rd|three)\b/.test(low) ? 2 : -1;
      if (!b.appts[i]) return fail(s, "Please say first or second.");
      return chooseAppt(s, b.appts[i]);
    }
    case "cancelConfirm": {
      if (NO.test(low)) return more(s, "Alright, I have kept your appointment as it is.");
      if (YES.test(low) || /cancel|remove|delete/.test(low)) { const r = tool(s, "cancel_appointment", { id: b.appt.id }); s.p.requests.push(`Cancelled ${apptText(r.appt)} (ID ${r.appt.id})`); unschedule(r.appt.id); return more(s, "Your appointment has been cancelled."); }
      return fail(s, "Please say yes to cancel, or no to keep it.");
    }
  }
  return fail(s, "Sorry, I did not understand. " + HELP);
}

function handleInner(s, said, raw) {
  const t = said.trim(), low = t.toLowerCase();
  if (s.state === "ESCALATED") {
    if (s.step === "landmark" && t) { s.landmark = t; s.step = "waiting"; log(s, "landmark", { said: t }); return "Thank you, I have told the staff where you are. A staff member will be with you shortly. Please stay on the line."; }
    return "A staff member will be with you shortly. Please stay on the line.";
  }
  const rf = safetyCheck([low, (raw || "").toLowerCase()]);            // safety first: before ANY other logic
  if (rf) { log(s, "red_flag", rf); return escalate(s, rf.urgency, `${rf.label}: "${rf.matched}"`, rf.suicide ? SUICIDE_MSG : EMERGENCY_MSG); }
  const kw = [low, (raw || "").toLowerCase()].map(x => x.match(SOS_NOW)).find(Boolean);   // "emergency", "ambulance", "bachao"... at ANY step of the call
  if (kw) return escalate(s, "HIGH", `Caller asked for emergency help during the call: "${kw[0]}"`, EMERGENCY_MSG);
  if (/don'?t understand|do not understand|didn'?t understand|samajh nahi|what do you mean|say (that )?again|repeat that/.test(low) && ++s.confused >= 3)
    return escalate(s, "MEDIUM", "Repeated confusion / 'I don't understand' loop", "I am sorry for the confusion. Let me connect you to a staff member who can help you. Please stay on the line.");

  if ([low, (raw || "").toLowerCase()].some(x => /\b(talk|speak|connect|transfer)\b.{0,25}\b(human|person|staff|agent|operator|receptionist|someone)\b|\breal person\b|\bhuman\b|\boperator\b|इंसान से|स्टाफ से|कर्मचारी से|ಸಿಬ್ಬಂದಿ/.test(x)))
    return escalate(s, "MEDIUM", "Caller asked for a human", "Of course. I am connecting you to a staff member now. Please stay on the line.");
  if (s.step === "offerStaff") {
    if (YES.test(low)) return escalate(s, "MEDIUM", "Caller asked for staff after repeated misunderstanding", "Certainly. I am connecting you to a staff member now. Please stay on the line.");
    s.step = s.prevStep; s.fails = 0; return "Okay, let us try again. " + s.lastAsk;
  }
  if (s.state === "IDENTIFY" && s.step === "name") {
    const name = t.replace(/^(my name is|i am|i'm|this is|it is|it's|name is|call me)\s+/i, "").replace(/[^\p{L}\s'-]/gu, "").trim().split(/\s+/).slice(0, 3).join(" ");
    if (!name) return fail(s, "Sorry, I did not catch your name. Could you say it again?");
    s.p.name = name; s.step = "ptype"; return ok(s, `Thank you ${name}. Are you a new patient, or have you visited us before?`);
  }
  if (s.state === "IDENTIFY" && s.step === "ptype") {
    let k = /\b(new|first|never|not|hosa)\b/.test(low) ? "new" : /\b(return|returning|old|before|already|existing|visited|again|yes|haleya)\b/.test(low) ? "returning" : null;
    let note = "";
    if (!k) { if (++s.ptypeTries < 2) return "Please say new patient, or returning patient."; k = "new"; note = "That is fine, I will note you as a new patient. "; }
    s.p.patientType = k; setState(s, "INTENT"); s.step = "intent"; return ok(s, note + "Welcome. How can I help you today? " + HELP);
  }
  if (s.step === "problem") { s.b.problemText = t; return step(s, low); }   // describing symptoms here is expected, not a request for medical advice
  if (/\b(bye|goodbye|good bye)\b/.test(low)) return end(s);
  if (ADVICE.test(low)) return ok(s, "I am an AI assistant, so I cannot give medical advice or suggest medicines. I can book you an appointment with a doctor, or connect you to a staff member. What would you like?");
  if (/never ?mind|start over|go back|forget it/.test(low)) { s.step = "intent"; s.b = {}; setState(s, "INTENT"); return ok(s, "No problem. " + HELP); }

  const hit = INTENTS.find(([, , re]) => re.test(low));
  if (["dept", "doctor", "date", "infoDept", "prepDept", "pick"].includes(s.step) && hit && hit[0] !== "book" && /re-?schedul|cancel|queue|token|timing|preparation/.test(low)) return ok(s, startIntent(s, hit[0], low));   // caller changed their mind mid-flow
  if ((s.step === "intent" || s.step === "more") && /^\s*(an |the )?appointments?\s*[.!?]?\s*$/.test(low)) return ok(s, "Would you like to book a new appointment, reschedule one, or cancel one?");
  if (s.step === "more") { if (!hit && BYE.test(low)) return end(s); if (!hit && YES.test(low)) return ok(s, "Of course. How can I help you? " + HELP); if (!hit) return fail(s, "Sorry, I did not understand. " + HELP); }
  if (s.step === "intent" || s.step === "more") return hit ? ok(s, startIntent(s, hit[0], low)) : fail(s, "Sorry, I did not understand. " + HELP);
  return step(s, low);
}

export function handoff(s) {
  const said = (s.transcript || []).filter(x => x.who === "caller").slice(-2).map(x => x.text).join(" / ");
  return { id: "H" + Date.now().toString(36), call: s.id, name: s.p.name || "Unknown", lang: s.lang, urgency: s.urgency || "MEDIUM", reason: s.reason || "Unspecified",
    summary: `${s.p.name || "Caller (name not given)"}, ${s.p.patientType || "unknown type"} patient, language ${s.lang}, phone ending ${String(s.phone).slice(-4)}.\nCall topic: ${s.p.intent || "not stated yet"}. ${s.p.requests.join("; ")}\nLast said: "${said}"`,
    ts: new Date().toISOString(), handled: false, transcript: (s.transcript || []).slice(-10) };
}
