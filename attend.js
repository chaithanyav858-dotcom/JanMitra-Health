// "Are you coming today?": asks every patient before the appointment, so a time nobody will use can go to someone else.
// 1. About 3 hours before (the evening before for early appointments): an SMS, with a Yes/No page when PUBLIC_URL is set.
// 2. No answer after 30 minutes: the AI calls.
// 3. Still no answer: the appointment STAYS BOOKED and staff see it on the doctor's list. Silence never cancels anything.
// Only two things free a time: the patient says no AND then confirms cancelling, or a staff member presses "Free this slot".
import { randomBytes } from "node:crypto";
import * as H from "./hospital.js";
import { db } from "./db.js";

const MIN = 60000, HOUR = 60 * MIN;
export const CALL_AFTER_MS = 30 * MIN, LAST_MS = 45 * MIN;      // LAST_MS: too close to the appointment to start asking or calling
const RING_MS = () => (+process.env.REBOOK_RING_SECONDS || 60) * 1000, TALK_MS = 15 * MIN;
export const enabled = () => process.env.ATTENDANCE_CHECK !== "off";
let hooks = { sms: async () => "sent", call: () => {}, cancelled: () => {}, tell: () => {}, log: () => {} };
export const setup = h => { hooks = { ...hooks, ...h }; };

db.exec("CREATE TABLE IF NOT EXISTS attendance (appt TEXT PRIMARY KEY, data TEXT)");
const all = () => db.prepare("SELECT data FROM attendance").all().map(r => JSON.parse(r.data));
const save = r => { db.prepare("INSERT OR REPLACE INTO attendance VALUES (?,?)").run(r.appt, JSON.stringify(r)); return r; };
export const startOf = a => new Date(a.date + "T00:00:00").getTime() + a.time * MIN;
const booked = id => { const a = H.get_appointment({ id }); return a?.status === "booked" ? a : null; };
const same = (r, a) => r && a && r.date === a.date && r.time === a.time;      // after a reschedule the old answer no longer counts
export const get = id => { const x = db.prepare("SELECT data FROM attendance WHERE appt=?").get(id); return x ? JSON.parse(x.data) : null; };
const current = a => { const r = get(a.id); return same(r, a) ? r : null; };

export function askAt(a) {                         // when to ask: 3 hours before, but never before 8 in the morning
  const t = new Date(startOf(a) - (+process.env.ATTENDANCE_HOURS || 3) * HOUR);
  if (t.getHours() < 8 || H.dkey(t) !== a.date) { const e = new Date(a.date + "T18:00:00"); e.setDate(e.getDate() - 1); return e.getTime(); }
  return t.getTime();
}
const skip = (a, t) => /0000000000$/.test(a.phone)                                   // the made-up demo patients
  || (a.created && (H.dkey(new Date(a.created)) === a.date || a.created > askAt(a) - 3 * HOUR))   // only just booked: they know
  || (a.confirmedAt && t - a.confirmedAt < 12 * HOUR);                                // said "I am coming" on the reminder call a few hours ago
export const dayWord = a => { const t = new Date(H.now()), m = new Date(t); m.setDate(m.getDate() + 1); return a.date === H.dkey(t) ? "today" : a.date === H.dkey(m) ? "tomorrow" : "on " + H.fmtDate(a.date); };
const docName = a => H.doctors.find(d => d.id === a.doctorId)?.name || "the doctor";
export const what = a => `${docName(a)} ${dayWord(a)} at ${H.fmtTime(a.time)}`;
export const manager = a => a.bookedBy ? a.bookedBy.split(",")[0] : a.name;            // who we talk to: the family member who booked, or the patient
export const smsText = (a, link) => `JanMitra Health: ${a.bookedBy ? a.name + " has" : "You have"} an appointment with ${what(a)}. ${a.bookedBy ? `Is ${a.name}` : "Are you"} coming?${link ? "" : " If you cannot come, please call us."}`;

const fresh = (a, more) => save({ appt: a.id, date: a.date, time: a.time, token: randomBytes(12).toString("hex"), askedAt: H.now(), ...more });
function ask(a) {
  const r = fresh(a, { status: "asked", callAt: H.now() + CALL_AFTER_MS }); hooks.log("attendance_asked", { appt: a.id, by: "sms" });
  Promise.resolve(hooks.sms(a, r)).then(st => { if (st !== "failed") return; const n = get(a.id); if (n?.status === "asked" && n.token === r.token) save({ ...n, callAt: H.now() }); }).catch(() => {});   // the SMS did not go: call now
}
function call(a, r) { save({ ...r, status: "calling", ringAt: H.now() }); hooks.log("attendance_call", { appt: a.id }); hooks.call(a); }
const noAnswer = (r, why) => { save({ ...r, status: "no_answer", why }); hooks.log("attendance_no_answer", { appt: r.appt, why }); };
export function askNow(a) { call(a, fresh(a, { demo: true })); }                     // demo button: the AI call rings now, no SMS

export function tick() {                           // every few seconds from server.js
  const t = H.now();
  if (enabled()) for (const a of db.prepare("SELECT * FROM appointments WHERE status='booked' AND date>=? AND date<=?").all(H.dkey(new Date(t)), H.dkey(new Date(t + 36 * HOUR)))) {
    const at = askAt(a), r = current(a);
    if (t < at || t > startOf(a) - LAST_MS || skip(a, t) || (r && !(r.demo && r.askedAt < at))) continue;   // a demo call does not replace the real question
    ask(a);
  }
  for (const r of all()) {
    if (!["asked", "calling", "talking"].includes(r.status)) continue;
    const a = booked(r.appt); if (!same(r, a)) { save({ ...r, status: "closed" }); continue; }   // cancelled or moved meanwhile
    if (r.status === "asked" && t >= r.callAt) { if (t > startOf(a) - LAST_MS) noAnswer(r, "No answer to the SMS"); else call(a, r); }
    else if (r.status === "calling" && t - r.ringAt > RING_MS()) noAnswer(r, "Did not pick up the call");
    else if (r.status === "talking" && t - r.talkAt > TALK_MS) noAnswer(r, "No answer during the call");
  }
}
export const answered = id => { const r = get(id); if (r?.status === "calling") save({ ...r, status: "talking", talkAt: H.now() }); };
export const callEnded = (id, why = "The call ended without an answer") => { const r = get(id); if (["calling", "talking"].includes(r?.status)) noAnswer(r, why); };   // "no" without a decision stays "no": staff see it

// yes = coming; no = not coming, nothing is cancelled yet; cancel = the second, clear answer: the time is freed
export function answer(id, a3, via, extra = {}) {
  const a = booked(id), r = get(id); if (!same(r, a) || H.now() > startOf(a)) return { ok: false };
  if (a3 === "yes") { H.confirm_appointment({ id }); save({ ...r, status: "yes", via, late: !!extra.late }); }
  else if (a3 === "no") save({ ...r, status: "no", via, why: "Said not coming" });
  else if (a3 === "cancel" && r.status === "no") cancel(a, { ...r, status: "cancelled", via });
  else return { ok: false };
  hooks.log("attendance_answer", { appt: id, answer: a3, via }); return { ok: true, appt: H.get_appointment({ id }) };
}
function cancel(a, r) { save(r); H.cancel_appointment({ id: a.id }); hooks.cancelled(a); }   // cancelling offers the time to the waiting list (rebook.js)
export function free(id, by) {                     // staff button. Only for patients who said no or could not be reached.
  const a = booked(id), r = get(id); if (!same(r, a) || !["no", "no_answer"].includes(r.status)) return { ok: false, reason: "This time cannot be freed: the patient has answered, or the appointment has changed." };
  cancel(a, { ...r, status: "freed", by }); hooks.log("attendance_freed", { appt: id, by }); hooks.tell(a, r.status); return { ok: true };
}
export function came(id, by) {                     // staff phoned them and they are coming
  const a = booked(id), r = get(id); if (!same(r, a) || !["no", "no_answer"].includes(r.status)) return { ok: false, reason: "Nothing to change." };
  return answer(id, "yes", "staff " + (by || ""));
}

// ---------- The patient's page (secret link from the SMS) and the staff page ----------
export const byToken = t => { const r = /^[0-9a-f]{24}$/.test(t || "") ? all().find(x => x.token === t) : null; return r || null; };
export function page(token) {
  const r = byToken(token), a = r && H.get_appointment({ id: r.appt }); if (!a) return null;
  const open = same(r, a) && a.status === "booked" && H.now() <= startOf(a);
  return { id: a.id, lang: a.lang || "en-IN", status: a.status !== "booked" ? "cancelled" : !open ? "closed" : r.status === "yes" ? "yes" : r.status === "no" ? "no" : "ask",
    question: `${a.bookedBy ? a.name + " has" : "You have"} an appointment with ${what(a)}. ${a.bookedBy ? `Is ${a.name}` : "Are you"} coming?` };
}
const LABEL = { asked: "Asked by SMS", calling: "AI is calling", talking: "On the call", yes: "Coming", no: "Said not coming", no_answer: "No answer" };
export const label = a => { const r = current(a); return r && LABEL[r.status] ? { status: r.status, label: r.late ? "Coming, may be late" : LABEL[r.status] } : null; };
export function staffView() {
  const t = H.now(), n = { yes: 0, waiting: 0, no: 0, no_answer: 0, freed: 0 }, todo = [], refunds = [];
  for (const r of all()) {
    const a = H.get_appointment({ id: r.appt }); if (!same(r, a) || startOf(a) < t) continue;
    if (["cancelled", "freed"].includes(r.status)) { n.freed++; if (["paid", "claimed"].includes(a.pay)) refunds.push({ id: a.id, name: a.name }); continue; }
    if (a.status !== "booked") continue;
    if (r.status === "yes") n.yes++; else if (["asked", "calling", "talking"].includes(r.status)) n.waiting++;
    else if (n[r.status] != null) { n[r.status]++; todo.push({ id: a.id, name: a.name, who: a.bookedBy ? a.bookedBy : "", phone: a.phone, when: `${H.fmtDate(a.date)}, ${H.fmtTime(a.time)}`, at: startOf(a), doctor: docName(a), status: r.status, why: r.why || "" }); }
  }
  return { on: enabled(), counts: n, todo: todo.sort((x, y) => x.at - y.at), refunds };
}
