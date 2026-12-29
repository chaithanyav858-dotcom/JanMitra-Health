// Mock hospital backend. ALL DATA IS SYNTHETIC. Replace these functions with real hospital APIs later.
import { db } from "./db.js";
const pad = n => String(n).padStart(2, "0");
export const dkey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fmtTime = m => { const h = Math.floor(m / 60), mm = m % 60; return `${(h + 11) % 12 + 1}${mm ? ":" + pad(mm) : ""} ${h < 12 ? "AM" : "PM"}`; };
export const fmtDate = k => new Date(k + "T00:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const list = a => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];

const D = (id, name, dept, languages, days, start, end) => ({ id, name, dept, languages, days, start, end });
export const doctors = [
  D("d1", "Dr. Anita Rao", "General Medicine", ["English", "Kannada", "Hindi"], [1, 2, 3, 4, 5, 6], 9, 13),
  D("d2", "Dr. Suresh Kumar", "General Medicine", ["English", "Hindi", "Tamil"], [1, 2, 3, 4, 5], 14, 18),
  D("d3", "Dr. Meera Nair", "Cardiology", ["English", "Malayalam", "Hindi"], [1, 3, 5], 10, 14),
  D("d4", "Dr. Arjun Patil", "Orthopedics", ["English", "Kannada", "Marathi"], [2, 4, 6], 9, 13),
  D("d5", "Dr. Fatima Khan", "Pediatrics", ["English", "Hindi", "Telugu"], [1, 2, 3, 4, 5, 6], 10, 16),
  D("d6", "Dr. Lakshmi Iyer", "Gynecology", ["English", "Tamil", "Kannada"], [1, 2, 4, 5], 9, 13),
  D("d7", "Dr. Rohan Gupta", "Dermatology", ["English", "Hindi", "Punjabi"], [2, 3, 6], 11, 15),
  D("d8", "Dr. Kavya Shetty", "ENT", ["English", "Kannada", "Telugu"], [1, 3, 5, 6], 14, 18)];
const doc = id => doctors.find(d => d.id === id);
const dayText = days => {                       // [1,2,3,4,5,6] -> "Monday to Saturday"; [1,3,5] -> "Monday, Wednesday and Friday"
  const r = []; for (const x of days) { const l = r[r.length - 1]; if (l && l[l.length - 1] === x - 1) l.push(x); else r.push([x]); }
  return list(r.flatMap(g => g.length > 2 ? [`${DAYS[g[0]]} to ${DAYS[g[g.length - 1]]}`] : g.map(x => DAYS[x])));
};
const docTimings = d => `${d.name} sees patients on ${dayText(d.days)}, from ${fmtTime(d.start * 60)} to ${fmtTime(d.end * 60)}`;
const nextId = () => "A" + ((db.prepare("SELECT MAX(CAST(SUBSTR(id,2) AS INTEGER)) m FROM appointments").get().m || 1000) + 1);

// seed a few synthetic bookings (first run only) so some slots are already taken
if (!db.prepare("SELECT COUNT(*) c FROM appointments").get().c) { const t = new Date(); t.setDate(t.getDate() + 1); for (const [d, m] of [["d1", 600], ["d1", 630], ["d3", 660]]) db.prepare("INSERT INTO appointments (id,phone,name,doctorId,date,time,status,confirmed,complaint,lang,ptype) VALUES (?,?,?,?,?,?,?,0,?,?,?)").run(nextId(), "+910000000000", "Demo Patient", d, dkey(t), m, "booked", "Routine check-up", "en-IN", "returning"); }

export const get_appointment = ({ id }) => db.prepare("SELECT * FROM appointments WHERE id=?").get(id);
export const confirm_appointment = ({ id }) => { db.prepare("UPDATE appointments SET confirmed=1, confirmedAt=? WHERE id=?").run(clock(), id); return { ok: true }; };
export const list_departments = () => ({ ok: true, departments: [...new Set(doctors.map(d => d.dept))] });
export const list_doctors = ({ dept }) => ({ ok: true, doctors: doctors.filter(d => d.dept === dept).map(d => ({ ...d, timings: docTimings(d) })) });
// ---------- Stage 7: leave days and holds. clock() is replaceable so tests can move time. ----------
let clock = () => Date.now();
export const setClock = f => { clock = f || (() => Date.now()); };
export const now = () => clock();
export const on_leave = ({ doctorId, date }) => !!db.prepare("SELECT 1 FROM doctor_leave WHERE doctorId=? AND date=?").get(doctorId, date);
export const set_leave = ({ doctorId, date, by }) => { db.prepare("INSERT OR IGNORE INTO doctor_leave VALUES (?,?,?,?)").run(doctorId, date, by || null, new Date(clock()).toISOString()); return { ok: true }; };
const heldTimes = (doctorId, date, hold) => db.prepare("SELECT time FROM holds WHERE doctorId=? AND date=? AND exp>? AND id<>?").all(doctorId, date, clock(), hold || "").map(r => r.time);
export const get_hold = ({ id }) => { const h = db.prepare("SELECT * FROM holds WHERE id=?").get(id || ""); return h && h.exp > clock() ? { ...h } : null; };
export const release_hold = ({ id }) => { db.prepare("DELETE FROM holds WHERE id=?").run(id || ""); return { ok: true }; };
export const hold_slot = ({ doctorId, date, time, owner, ms }) => {      // keep a free slot for one patient; nobody else can book it until it expires
  const s = get_available_slots({ doctorId, date }); if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot is not free." };
  const id = "H" + Math.random().toString(36).slice(2, 10) + clock().toString(36);
  db.prepare("INSERT INTO holds VALUES (?,?,?,?,?,?)").run(id, doctorId, date, time, clock() + ms, owner || null); return { ok: true, id, exp: clock() + ms };
};
export const freed = [];                                   // listeners: a booked slot became free (cancel, reschedule, move)
const emitFreed = a => { if (a && !on_leave(a)) for (const f of freed) try { f({ doctorId: a.doctorId, date: a.date, time: a.time }); } catch (e) { console.error("freed listener:", e.message); } };
export const affected_appointments = ({ doctorId, date }) => db.prepare("SELECT * FROM appointments WHERE doctorId=? AND date=? AND status='booked' ORDER BY time").all(doctorId, date).map(a => ({ ...a }));
export const SLOT = 30;                         // minutes per patient
export const freeRanges = slots => {              // [9:00, 9:30, 10:00, 11:00, 11:30] -> ["from 9 AM to 10:30 AM", "from 11 AM to 12 PM"]: how a person says it
  const r = []; for (const x of slots) { const l = r[r.length - 1]; if (l && l[1] === x) l[1] = x + SLOT; else r.push([x, x + SLOT]); }
  return r.map(([a, b]) => b - a === SLOT ? "at " + fmtTime(a) : `from ${fmtTime(a)} to ${fmtTime(b)}`);
};
export const get_available_slots = ({ doctorId, date, hold }) => {
  const d = doc(doctorId), day = new Date(date + "T00:00:00").getDay();
  if (!d) return { ok: false, slots: [], reason: "Unknown doctor." };
  if (!d.days.includes(day)) return { ok: false, reason: `${d.name} is not available on ${DAYS[day]}. ${docTimings(d)}.` };
  if (on_leave({ doctorId, date })) return { ok: false, slots: [], reason: `${d.name} is not available on ${fmtDate(date)}.` };
  const now = new Date(clock()), isToday = date === dkey(now), taken = [...db.prepare("SELECT time FROM appointments WHERE doctorId=? AND date=? AND status='booked'").all(doctorId, date).map(r => r.time), ...heldTimes(doctorId, date, hold)];
  const slots = []; for (let m = d.start * 60; m < d.end * 60; m += SLOT) if (!taken.includes(m) && !(isToday && m <= now.getHours() * 60 + now.getMinutes() + 30)) slots.push(m);
  return { ok: slots.length > 0, slots, reason: slots.length ? "" : `${d.name} is not available on ${fmtDate(date)}. All appointments that day are taken.` };
};
// phone = the caller's number (they manage the booking). For a caregiver booking, name/age are the patient's, bookedBy says who called,
// and patientPhone (optional) is the patient's own mobile, which also gets the reminder.
const clash = ({ name, phone, date, time, except }) => !!db.prepare("SELECT id FROM appointments WHERE status='booked' AND date=? AND time=? AND lower(name)=lower(?) AND (phone=? OR patientPhone=?) AND id<>?").get(date, time, name, phone, phone, except || "");
export const book_appointment = ({ name, phone, doctorId, date, time, complaint, lang, ptype, age, bookedBy, patientPhone, hold }) => {
  const s = get_available_slots({ doctorId, date, hold });
  if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot was just taken." };
  if (clash({ name, phone: patientPhone || phone, date, time })) return { ok: false, reason: `${name} already has an appointment at that time.` };   // one patient, one place at a time
  db.prepare("INSERT OR IGNORE INTO patients (name,phone,created) VALUES (?,?,?)").run(name, patientPhone || phone, new Date().toISOString());
  const id = nextId(); db.prepare("INSERT INTO appointments (id,phone,name,doctorId,date,time,status,confirmed,complaint,lang,ptype,age,bookedBy,patientPhone,created) VALUES (?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)")
    .run(id, phone, name, doctorId, date, time, "booked", complaint || null, lang || null, ptype || null, age ?? null, bookedBy || null, patientPhone || null, clock());
  if (hold) release_hold({ id: hold });
  return { ok: true, appt: get_appointment({ id }) };
};
// the patient's own number finds it too, so a parent can call about the booking their child made
export const find_appointments = ({ phone }) => ({ ok: true, appts: db.prepare("SELECT * FROM appointments WHERE (phone=? OR patientPhone=?) AND status='booked' AND date>=? ORDER BY date,time").all(phone, phone, dkey(new Date())).map(a => ({ ...a })) });
export const reschedule_appointment = ({ id, date, time }) => {
  const a = get_appointment({ id }), s = get_available_slots({ doctorId: a.doctorId, date });
  if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot is not available." };
  if (clash({ name: a.name, phone: a.patientPhone || a.phone, date, time, except: id })) return { ok: false, reason: `${a.name} already has another appointment at that time.` };
  db.prepare("UPDATE appointments SET date=?, time=? WHERE id=?").run(date, time, id); emitFreed(a); return { ok: true, appt: get_appointment({ id }) };
};
export const move_appointment = ({ id, doctorId, date, time, hold }) => {   // rebooking: may change the doctor too; uses the slot held for this patient
  const a = get_appointment({ id }); if (!a || a.status !== "booked") return { ok: false, reason: "That appointment is no longer booked." };
  const s = get_available_slots({ doctorId, date, hold });
  if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot is not available." };
  if (clash({ name: a.name, phone: a.patientPhone || a.phone, date, time, except: id })) return { ok: false, reason: `${a.name} already has another appointment at that time.` };
  db.prepare("UPDATE appointments SET doctorId=?, date=?, time=? WHERE id=?").run(doctorId, date, time, id); if (hold) release_hold({ id: hold });
  emitFreed(a); return { ok: true, appt: get_appointment({ id }) };
};
export const cancel_appointment = ({ id }) => { const a = get_appointment({ id }); db.prepare("UPDATE appointments SET status='cancelled' WHERE id=?").run(id); if (a?.status === "booked") emitFreed(a); return { ok: true, appt: get_appointment({ id }) }; };
export const get_queue_status = ({ phone }) => {
  const today = dkey(new Date()), a = db.prepare("SELECT * FROM appointments WHERE (phone=? OR patientPhone=?) AND status='booked' AND date=?").get(phone, phone, today);
  if (!a) return { ok: false };
  const q = db.prepare("SELECT id FROM appointments WHERE doctorId=? AND date=? AND status='booked' ORDER BY time").all(a.doctorId, today);
  const token = q.findIndex(x => x.id === a.id) + 1, ahead = Math.min(token - 1, 3);   // synthetic: pretend up to 3 are ahead
  return { ok: true, appt: { ...a }, token, ahead, waitMin: ahead * 10 };
};
const PREP = { default: "Please arrive 15 minutes early, and carry a photo ID, your previous reports and a list of the medicines you currently take. If your doctor has asked for any test, the hospital staff will tell you how to prepare for it.",
  Pediatrics: "Please bring the child's vaccination card and previous reports, and arrive 15 minutes early.", Gynecology: "Please bring your previous reports and scans, and arrive 15 minutes early." };
export const get_visit_instructions = ({ dept }) => ({ ok: true, text: PREP[dept] || PREP.default });
export const doctor_timings = d => docTimings(d);

// ---------- Hospital information (DEMO DATA: replace with the real hospital's details) ----------
// The AI reads these answers word for word: it never makes up fees, schemes or addresses. Edit the text here.
// Checked in order, so put the more specific topics first. Patterns match the caller's words after translation to English.
export const FEE = 300;                       // consultation fee in rupees (also used by the payment option, pay.js)
export const INFO = [
  ["ayushman", /ayushman|pm-?jay|arogya|health card|golden card|insurance|\bcghs\b|\besi\b|\bbpl\b|ration card|free treatment|treatment (is )?free|free of cost|is it free|for free/,
    "Yes. Ayushman Bharat cards are accepted at this hospital. With an Ayushman card, the consultation and covered treatments are free. Please bring the Ayushman card and Aadhaar card of the patient. Patients with a BPL ration card also get a free consultation."],
  ["fees", /\bfees?\b|consultation (fee|charge)|\bcharges?\b|\bcost|\bprice|how much (?!time)|how much money|\bpay\b|payment|rupees|expensive|\bupi\b/,
    `A doctor's consultation costs ${FEE} rupees. It is free with an Ayushman Bharat card or a BPL ration card. You can pay by cash or UPI at the registration counter.`],
  ["documents", /documents?|papers|aadhaa?r|\bid proof|what (should|do|to|must) .*(bring|carry)|(bring|carry) (with|along)|anything to (bring|carry)/,
    "Please bring an Aadhaar card or another photo ID, your Ayushman Bharat card if you have one, and your old prescriptions and reports. A list of the medicines you take now also helps the doctor."],
  ["location", /where is (the |your |this )?hospital|address|location|where are you|how (do i|can i|to) (reach|come|get)|which bus|\bbus\b|\bmetro\b|directions|route|landmark/,
    "JanMitra Hospital is on MG Road, next to the City Bus Stand. Bus numbers 201 and 335 stop at the hospital gate. The nearest metro station is MG Road, a five minute walk away."],
  ["hours", /hospital (open|close|timing|hours)|when (is|does) (the |your )?hospital (open|close)|is (the |your )?hospital open|opening|closing time|visiting hours|visitors?|open on sunday|holiday|open (at|in the) night|24 hours/,
    "The hospital outpatient department is open from 9 AM to 6 PM, Monday to Saturday. The emergency department and the pharmacy are open 24 hours, every day. Visiting hours for admitted patients are 4 PM to 7 PM."],
  ["pharmacy", /pharmacy|medical shop|chemist|medicine shop|buy medicines?|get (my )?medicines?/,
    "The hospital pharmacy is on the ground floor, near the main entrance. It is open 24 hours, every day. Generic medicines are available at lower prices at the Jan Aushadhi counter."],
  ["lab", /\blab\b|laborator|blood test|urine test|sugar test|x-?ray|\bscan\b|ultrasound|\becg\b|\bmri\b|\bct\b/,
    "The laboratory is on the first floor. It is open from 7 AM to 9 PM. If a test needs any preparation, your doctor or the lab staff will tell you. Reports are usually ready the same evening."],
  ["facilities", /wheelchair|stretcher|parking|\blift\b|elevator|toilet|washroom|canteen|\bfood\b|drinking water|ramp|disabled/,
    "Wheelchairs are free at the main entrance, and staff will help you. There is a ramp and a lift to every floor, free parking near the gate, clean toilets on every floor, and a canteen on the ground floor."]];
export const hospital_info = ({ text }) => { const hit = INFO.find(([, re]) => re.test(text)); return hit ? { ok: true, topic: hit[0], text: hit[2] } : { ok: false }; };
// Family member to inform in an emergency, remembered against the patient's own phone number
export const get_family = ({ phone }) => db.prepare("SELECT family FROM patients WHERE phone=?").get(phone)?.family || null;
export const set_family = ({ phone, family, name }) => {
  db.prepare("INSERT OR IGNORE INTO patients (name,phone,created) VALUES (?,?,?)").run(name || null, phone, new Date().toISOString());
  db.prepare("UPDATE patients SET family=?, name=COALESCE(name, ?) WHERE phone=?").run(family, name || null, phone); return { ok: true };
};
export const booking_stats = () => {              // impact page: bookings made by the AI (the seeded demo bookings are not counted)
  const rows = db.prepare("SELECT doctorId, status, ptype FROM appointments WHERE phone<>'+910000000000'").all(), dept = {};
  for (const r of rows) if (r.status === "booked") { const d = doc(r.doctorId)?.dept || "Other"; dept[d] = (dept[d] || 0) + 1; }
  return { made: rows.length, active: rows.filter(r => r.status === "booked").length, cancelled: rows.filter(r => r.status === "cancelled").length, newPatients: rows.filter(r => r.ptype === "new").length, dept };
};
// Staff dashboard: every appointment, also past and cancelled ones. Only the last 4 digits of a number; bookings of people who deleted their data are left out.
export const all_bookings = (limit = 300) => db.prepare("SELECT * FROM appointments WHERE phone<>'' ORDER BY date DESC, time DESC LIMIT ?").all(limit).map(a => { const d = doc(a.doctorId), end = p => p ? String(p).slice(-4) : ""; return {
  id: a.id, name: a.name, date: a.date, dateText: fmtDate(a.date), min: a.time, time: fmtTime(a.time), doctor: d?.name || "", dept: d?.dept || "", status: a.status, complaint: a.complaint || "", age: a.age ?? null, bookedBy: a.bookedBy || "", lang: a.lang || "", ptype: a.ptype || "",
  confirmed: !!a.confirmed, pay: a.pay || "", created: a.created || null, phone: end(a.patientPhone || a.phone), callerEnd: end(a.phone) }; });
export const upcoming_appointments = () => db.prepare("SELECT * FROM appointments WHERE status='booked' AND date>=? ORDER BY date,time").all(dkey(new Date()))   // doctor's page
  .map(a => { const d = doc(a.doctorId); return { id: a.id, name: a.name, date: a.date, dateText: fmtDate(a.date), time: fmtTime(a.time), doctor: d?.name, dept: d?.dept, complaint: a.complaint || "", age: a.age ?? null, bookedBy: a.bookedBy || "", lang: a.lang || "", ptype: a.ptype || "", confirmed: !!a.confirmed, pay: a.pay || "" }; });
