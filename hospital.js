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
const docTimings = d => `${d.name} sees patients on ${list(d.days.map(x => DAYS[x]))}, from ${fmtTime(d.start * 60)} to ${fmtTime(d.end * 60)}`;
const nextId = () => "A" + ((db.prepare("SELECT MAX(CAST(SUBSTR(id,2) AS INTEGER)) m FROM appointments").get().m || 1000) + 1);

// seed a few synthetic bookings (first run only) so some slots are already taken
if (!db.prepare("SELECT COUNT(*) c FROM appointments").get().c) { const t = new Date(); t.setDate(t.getDate() + 1); for (const [d, m] of [["d1", 600], ["d1", 630], ["d3", 660]]) db.prepare("INSERT INTO appointments (id,phone,name,doctorId,date,time,status,confirmed,complaint,lang,ptype) VALUES (?,?,?,?,?,?,?,0,?,?,?)").run(nextId(), "+910000000000", "Demo Patient", d, dkey(t), m, "booked", "Routine check-up", "en-IN", "returning"); }

export const get_appointment = ({ id }) => db.prepare("SELECT * FROM appointments WHERE id=?").get(id);
export const confirm_appointment = ({ id }) => { db.prepare("UPDATE appointments SET confirmed=1 WHERE id=?").run(id); return { ok: true }; };
export const list_departments = () => ({ ok: true, departments: [...new Set(doctors.map(d => d.dept))] });
export const list_doctors = ({ dept }) => ({ ok: true, doctors: doctors.filter(d => d.dept === dept).map(d => ({ ...d, timings: docTimings(d) })) });
export const get_available_slots = ({ doctorId, date }) => {
  const d = doc(doctorId), day = new Date(date + "T00:00:00").getDay();
  if (!d.days.includes(day)) return { ok: false, reason: `${d.name} is not available on ${DAYS[day]}. ${docTimings(d)}.` };
  const now = new Date(), isToday = date === dkey(now), taken = db.prepare("SELECT time FROM appointments WHERE doctorId=? AND date=? AND status='booked'").all(doctorId, date).map(r => r.time);
  const slots = []; for (let m = d.start * 60; m < d.end * 60; m += 30) if (!taken.includes(m) && !(isToday && m <= now.getHours() * 60 + now.getMinutes() + 30)) slots.push(m);
  return { ok: slots.length > 0, slots, reason: slots.length ? "" : `${d.name} has no free slots on ${fmtDate(date)}.` };
};
export const book_appointment = ({ name, phone, doctorId, date, time, complaint, lang, ptype }) => {
  const s = get_available_slots({ doctorId, date });
  if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot was just taken." };
  db.prepare("INSERT OR IGNORE INTO patients (name,phone,created) VALUES (?,?,?)").run(name, phone, new Date().toISOString());
  const id = nextId(); db.prepare("INSERT INTO appointments (id,phone,name,doctorId,date,time,status,confirmed,complaint,lang,ptype) VALUES (?,?,?,?,?,?,?,0,?,?,?)").run(id, phone, name, doctorId, date, time, "booked", complaint || null, lang || null, ptype || null);
  return { ok: true, appt: get_appointment({ id }) };
};
export const find_appointments = ({ phone }) => ({ ok: true, appts: db.prepare("SELECT * FROM appointments WHERE phone=? AND status='booked' AND date>=? ORDER BY date,time").all(phone, dkey(new Date())).map(a => ({ ...a })) });
export const reschedule_appointment = ({ id, date, time }) => {
  const a = get_appointment({ id }), s = get_available_slots({ doctorId: a.doctorId, date });
  if (!s.ok || !s.slots.includes(time)) return { ok: false, reason: "That slot is not available." };
  db.prepare("UPDATE appointments SET date=?, time=? WHERE id=?").run(date, time, id); return { ok: true, appt: get_appointment({ id }) };
};
export const cancel_appointment = ({ id }) => { db.prepare("UPDATE appointments SET status='cancelled' WHERE id=?").run(id); return { ok: true, appt: get_appointment({ id }) }; };
export const get_queue_status = ({ phone }) => {
  const today = dkey(new Date()), a = db.prepare("SELECT * FROM appointments WHERE phone=? AND status='booked' AND date=?").get(phone, today);
  if (!a) return { ok: false };
  const q = db.prepare("SELECT id FROM appointments WHERE doctorId=? AND date=? AND status='booked' ORDER BY time").all(a.doctorId, today);
  const token = q.findIndex(x => x.id === a.id) + 1, ahead = Math.min(token - 1, 3);   // synthetic: pretend up to 3 are ahead
  return { ok: true, appt: { ...a }, token, ahead, waitMin: ahead * 10 };
};
const PREP = { default: "Please arrive 15 minutes early, and carry a photo ID, your previous reports and a list of the medicines you currently take. If your doctor has asked for any test, the hospital staff will tell you how to prepare for it.",
  Pediatrics: "Please bring the child's vaccination card and previous reports, and arrive 15 minutes early.", Gynecology: "Please bring your previous reports and scans, and arrive 15 minutes early." };
export const get_visit_instructions = ({ dept }) => ({ ok: true, text: PREP[dept] || PREP.default });
export const doctor_timings = d => docTimings(d);
export const upcoming_appointments = () => db.prepare("SELECT * FROM appointments WHERE status='booked' AND date>=? ORDER BY date,time").all(dkey(new Date()))   // doctor's page
  .map(a => { const d = doc(a.doctorId); return { id: a.id, name: a.name, date: a.date, dateText: fmtDate(a.date), time: fmtTime(a.time), doctor: d?.name, dept: d?.dept, complaint: a.complaint || "", lang: a.lang || "", ptype: a.ptype || "", confirmed: !!a.confirmed }; });
