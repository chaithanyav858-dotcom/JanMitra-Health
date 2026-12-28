// Stage 7: "Doctor unavailable" mass rebooking, and the smart waitlist.
// Staff pick a doctor and a date and confirm. Every affected patient is contacted (in their language, by flow.js), offered a slot
// that is HELD for them, and moved only after a yes. No answer or a no goes to the staff follow-up list.
// Waitlist: a freed slot is held for the next waiting patient for 10 minutes, then offered to the next one. Holds plus the
// one-booking-per-slot rule in db.js mean a slot is never booked twice.
import * as H from "./hospital.js";
import { db } from "./db.js";

export const WAIT_HOLD_MS = 10 * 60000;
export const CALL_HOLD_MS = 15 * 60000;
export const RING_MS = () => (+process.env.REBOOK_RING_SECONDS || 60) * 1000;
export const SEARCH_DAYS = 14;
let hooks = { contact: () => {}, notify: () => {}, log: () => {} };
export const setup = h => { hooks = { ...hooks, ...h }; };

export const jobs = db.prepare("SELECT data FROM rebook_jobs").all().map(r => JSON.parse(r.data));
const save = j => db.prepare("INSERT OR REPLACE INTO rebook_jobs VALUES (?,?)").run(j.id, JSON.stringify(j));
const docOf = id => H.doctors.find(d => d.id === id);
const addDays = (k, n) => { const d = new Date(k + "T00:00:00"); d.setDate(d.getDate() + n); return H.dkey(d); };
export const slotText = o => o ? `${docOf(o.doctorId)?.name} on ${H.fmtDate(o.date)} at ${H.fmtTime(o.time)}` : "";
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && !isNaN(Date.parse(d + "T00:00:00"));
const step = (it, what) => (it.log ||= []).push({ t: H.now(), what });

// Nearest free slot: the same day with another doctor of the department first, then the next days (same doctor first), closest to the old time.
export function findSlot(a, fromDate = a.date) {
  const d0 = docOf(a.doctorId); if (!d0) return null;
  const docs = [d0, ...H.doctors.filter(d => d.dept === d0.dept && d.id !== d0.id)], today = H.dkey(new Date(H.now()));
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const date = addDays(fromDate, i); if (date < today) continue;
    for (const d of docs) {
      const s = H.get_available_slots({ doctorId: d.id, date }); if (!s.ok) continue;
      const best = [...s.slots].sort((x, y) => Math.abs(x - a.time) - Math.abs(y - a.time))[0];
      if (best != null) return { doctorId: d.id, date, time: best };
    }
  }
  return null;
}

// ---------- Doctor unavailable ----------
export function preview({ doctorId, date }) {
  const d = docOf(doctorId); if (!d || !isDate(date)) return { ok: false, reason: "Pick a doctor and a date." };
  return { ok: true, doctor: d.name, date, dateText: H.fmtDate(date), started: jobs.some(j => j.doctorId === doctorId && j.date === date),
    patients: H.affected_appointments({ doctorId, date }).map(a => ({ id: a.id, name: a.name, time: H.fmtTime(a.time), phone: "…" + String(a.phone).slice(-4) })) };
}
export function start({ doctorId, date, by }) {
  const p = preview({ doctorId, date }); if (!p.ok) return p;
  if (p.started) return { ok: false, reason: "Rebooking has already started for this doctor and date." };
  H.set_leave({ doctorId, date, by });                    // from now on nobody can book this doctor on this date
  const j = { id: "R" + H.now().toString(36) + Math.random().toString(36).slice(2, 5), doctorId, date, by: by || "Staff", ts: H.now(), items: [] };
  for (const a of H.affected_appointments({ doctorId, date })) j.items.push({ appt: a.id, name: a.name, phone: a.phone, lang: a.lang || "en-IN", oldTime: a.time, status: "queued", log: [] });
  jobs.push(j); hooks.log("rebook_started", { job: j.id, doctorId, date, by: j.by, patients: j.items.length });
  j.items.forEach((_, i) => offerItem(j, i)); save(j);
  return { ok: true, job: view(j) };
}
function follow(j, it, why) { it.status = "follow_up"; it.reason = why; step(it, "Staff follow-up: " + why); hooks.log("rebook_follow_up", { job: j.id, appt: it.appt, why }); }
function offerItem(j, i) {
  const it = j.items[i], a = H.get_appointment({ id: it.appt }), slot = a && findSlot(a);
  if (!slot) return follow(j, it, `No free slot in the next ${SEARCH_DAYS} days`);
  const h = H.hold_slot({ ...slot, owner: `${j.id}:${i}`, ms: CALL_HOLD_MS });
  if (!h.ok) return follow(j, it, "Could not hold a slot");
  Object.assign(it, { status: "calling", hold: h.id, offer: slot, ringAt: H.now() }); step(it, "Calling, holding " + slotText(slot));
  hooks.contact(offerOf(`${j.id}:${i}`));
}

// ---------- Smart waitlist ----------
export function join({ name, phone, lang, doctorId, dept, fromDate, toDate }) {
  name = String(name || "").trim().slice(0, 60); phone = String(phone || "").trim();
  if (!name || phone.replace(/\D/g, "").length < 10) return { ok: false, reason: "Name and a 10 digit phone number are needed." };
  const d = doctorId ? docOf(doctorId) : null; if (doctorId && !d) return { ok: false, reason: "Unknown doctor." };
  dept = d ? d.dept : H.doctors.some(x => x.dept === dept) ? dept : null; if (!dept) return { ok: false, reason: "Pick a doctor or a department." };
  if ((fromDate && !isDate(fromDate)) || (toDate && !isDate(toDate))) return { ok: false, reason: "Dates must look like 2027-01-15." };
  const r = db.prepare("INSERT INTO waitlist (name,phone,lang,doctorId,dept,fromDate,toDate,created,status,offer) VALUES (?,?,?,?,?,?,?,?,'waiting',NULL)")
    .run(name, phone, lang || "en-IN", d?.id || null, dept, fromDate || null, toDate || null, H.now());
  hooks.log("waitlist_joined", { id: Number(r.lastInsertRowid), doctorId: d?.id || null, dept }); return { ok: true, id: Number(r.lastInsertRowid) };
}
const wRow = id => db.prepare("SELECT * FROM waitlist WHERE id=?").get(id);
const setW = (id, status, offer) => db.prepare("UPDATE waitlist SET status=?, offer=? WHERE id=?").run(status, offer === undefined ? wRow(id).offer : offer && JSON.stringify(offer), id);
export function slotFreed(slot, tried = []) {           // a booked slot became free: hold it for the next waiting patient who fits
  const d = docOf(slot.doctorId); if (!d) return null;
  const w = db.prepare("SELECT * FROM waitlist WHERE status='waiting' AND (doctorId=? OR (doctorId IS NULL AND dept=?)) AND (fromDate IS NULL OR fromDate<=?) AND (toDate IS NULL OR toDate>=?) ORDER BY created, id")
    .all(slot.doctorId, d.dept, slot.date, slot.date).find(w => !tried.includes(w.id));
  if (!w) return null;
  const h = H.hold_slot({ ...slot, owner: "w:" + w.id, ms: WAIT_HOLD_MS }); if (!h.ok) return null;
  const offer = { doctorId: slot.doctorId, date: slot.date, time: slot.time, hold: h.id, exp: h.exp, tried: [...tried, w.id], at: H.now() };
  setW(w.id, "offered", offer); hooks.log("waitlist_offered", { id: w.id, slot: slotText(offer) });
  hooks.contact(offerOf("w:" + w.id)); return w.id;
}
H.freed.push(s => slotFreed(s));

// ---------- The call: what to offer, and the patient's answer ----------
function find(ref) {
  ref = String(ref || "");
  if (ref.startsWith("w:")) { const w = wRow(+ref.slice(2)); return w ? { kind: "waitlist", w, offer: w.offer ? JSON.parse(w.offer) : null } : null; }
  const [id, i] = ref.split(":"), j = jobs.find(x => x.id === id), it = j?.items[+i];
  return it ? { kind: "rebook", j, it, offer: it.offer } : null;
}
export function offerOf(ref) {                         // what the AI tells the patient (flow.startOfferCall)
  const x = find(ref); if (!x || !x.offer) return null;
  if (x.kind === "waitlist") return { ref, kind: "waitlist", name: x.w.name, phone: x.w.phone, lang: x.w.lang, slot: slotText(x.offer), minutes: Math.round(WAIT_HOLD_MS / 60000) };
  return { ref, kind: "rebook", name: x.it.name, phone: x.it.phone, lang: x.it.lang, oldDoctor: docOf(x.j.doctorId).name, oldDate: H.fmtDate(x.j.date), oldTime: H.fmtTime(x.it.oldTime), slot: slotText(x.offer) };
}
export const status = ref => { const x = find(ref); return !x ? null : x.kind === "waitlist" ? x.w.status : x.it.status; };
export function answered(ref) { const x = find(ref); if (x?.kind === "rebook" && x.it.status === "calling") { x.it.status = "talking"; x.it.talkAt = H.now(); step(x.it, "Answered"); save(x.j); } }
export function answer(ref, yes) {
  const x = find(ref); if (!x) return { ok: false, reason: "unknown offer" };
  if (x.kind === "rebook") {
    const { j, it } = x;
    if (!["calling", "talking"].includes(it.status)) return { ok: false, reason: "This offer is no longer open." };
    if (!yes) { H.release_hold({ id: it.hold }); follow(j, it, "Patient said no to " + slotText(it.offer)); save(j); return { ok: true, booked: false }; }
    const m = H.move_appointment({ id: it.appt, ...it.offer, hold: it.hold });
    if (!m.ok) { H.release_hold({ id: it.hold }); follow(j, it, "Could not rebook: " + m.reason); save(j); return { ok: false, reason: m.reason }; }
    it.status = "rebooked"; step(it, "Rebooked: " + slotText(it.offer)); save(j); hooks.log("rebooked", { job: j.id, appt: it.appt });
    hooks.notify(it.phone, `JanMitra Health: your appointment ${it.appt} has moved to ${slotText(it.offer)}.`, it.lang);
    return { ok: true, booked: true, appt: m.appt, slot: slotText(it.offer) };
  }
  const { w, offer } = x;
  if (w.status !== "offered" || !offer || !H.get_hold({ id: offer.hold })) return { ok: false, reason: "This time is no longer kept for you." };
  if (!yes) { H.release_hold({ id: offer.hold }); setW(w.id, "waiting", null); hooks.log("waitlist_declined", { id: w.id }); slotFreed(offer, offer.tried); return { ok: true, booked: false }; }
  const b = H.book_appointment({ name: w.name, phone: w.phone, doctorId: offer.doctorId, date: offer.date, time: offer.time, lang: w.lang, ptype: "returning", hold: offer.hold });
  if (!b.ok) { H.release_hold({ id: offer.hold }); setW(w.id, "waiting", null); slotFreed(offer, offer.tried); return { ok: false, reason: b.reason }; }
  setW(w.id, "booked"); hooks.log("waitlist_booked", { id: w.id, appt: b.appt.id });
  hooks.notify(w.phone, `JanMitra Health: booked from the waiting list: ${slotText(offer)}. Appointment ID ${b.appt.id}.`, w.lang);
  return { ok: true, booked: true, appt: b.appt, slot: slotText(offer) };
}
export function callEnded(ref, why = "Call ended without a yes or no") {   // declined, hung up, or never decided
  const x = find(ref); if (!x) return;
  if (x.kind === "rebook" && ["calling", "talking"].includes(x.it.status)) { H.release_hold({ id: x.it.hold }); follow(x.j, x.it, why); save(x.j); }
  if (x.kind === "waitlist" && x.w.status === "offered") answer(ref, false);
}
export function tick() {                               // every 2 s from server.js: no answer -> follow-up; waitlist hold over -> next patient
  const t = H.now();
  for (const j of jobs) {
    let ch = false;
    for (const it of j.items) {
      if (it.status === "calling" && t - it.ringAt > RING_MS()) { H.release_hold({ id: it.hold }); follow(j, it, "No answer"); ch = true; }
      else if (it.status === "talking" && t - it.talkAt > CALL_HOLD_MS) { H.release_hold({ id: it.hold }); follow(j, it, "No decision during the call"); ch = true; }
    }
    if (ch) save(j);
  }
  for (const w of db.prepare("SELECT * FROM waitlist WHERE status='offered'").all()) {
    const o = JSON.parse(w.offer); if (t <= o.exp) continue;
    H.release_hold({ id: o.hold }); setW(w.id, "waiting", null); hooks.log("waitlist_offer_expired", { id: w.id }); slotFreed(o, o.tried);
  }
}
export function followDone(ref, by) { const x = find(ref); if (x?.kind !== "rebook" || x.it.status !== "follow_up") return { ok: false }; x.it.status = "staff_done"; step(x.it, "Handled by " + (by || "staff")); save(x.j); return { ok: true }; }

// ---------- Staff page view (only the last 4 digits of phone numbers) ----------
export function view(j) {
  const c = s => j.items.filter(i => i.status === s).length;
  return { id: j.id, doctor: docOf(j.doctorId)?.name, date: j.date, dateText: H.fmtDate(j.date), by: j.by, ts: j.ts,
    counts: { total: j.items.length, rebooked: c("rebooked"), inProgress: c("calling") + c("talking") + c("queued"), followUp: c("follow_up"), staffDone: c("staff_done") },
    items: j.items.map((it, i) => ({ ref: `${j.id}:${i}`, name: it.name, phone: "…" + String(it.phone).slice(-4), lang: it.lang, appt: it.appt, oldTime: H.fmtTime(it.oldTime),
      status: it.status, offer: slotText(it.offer), reason: it.reason || "", last: it.log?.at(-1)?.what || "" })) };
}
export const waitlistView = () => db.prepare("SELECT * FROM waitlist WHERE status IN ('waiting','offered','booked') ORDER BY created DESC LIMIT 50").all()
  .map(w => { const o = w.offer && JSON.parse(w.offer); return { id: w.id, name: w.name, phone: "…" + String(w.phone).slice(-4), want: w.doctorId ? docOf(w.doctorId)?.name : w.dept,
    status: w.status, offer: o ? slotText(o) : "", left: o && w.status === "offered" ? Math.max(0, Math.round((o.exp - H.now()) / 1000)) : null }; });
export const state = () => ({ jobs: [...jobs].reverse().slice(0, 10).map(view), waitlist: waitlistView(),
  doctors: H.doctors.map(d => ({ id: d.id, name: d.name, dept: d.dept })), followUps: jobs.flatMap(j => view(j).items.filter(i => i.status === "follow_up")) });
