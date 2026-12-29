// SQLite database (built into Node 22.5+, no install needed). One file: janmitra.db
import { DatabaseSync } from "node:sqlite";
export const db = new DatabaseSync(process.env.DB_FILE || "janmitra.db");
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS patients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone TEXT UNIQUE, created TEXT);
CREATE TABLE IF NOT EXISTS appointments (id TEXT PRIMARY KEY, phone TEXT, name TEXT, doctorId TEXT, date TEXT, time INTEGER, status TEXT, confirmed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, phone TEXT, name TEXT, lang TEXT, dir TEXT, state TEXT, urgency TEXT, started INTEGER, last INTEGER, transcript TEXT, notes TEXT);
CREATE TABLE IF NOT EXISTS escalations (id TEXT PRIMARY KEY, call TEXT, data TEXT, handled INTEGER DEFAULT 0, ts TEXT);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, provider TEXT, to_phone TEXT, body TEXT, status TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, call TEXT, name TEXT, type TEXT, detail TEXT);
`);
// Columns added later: older databases get them on start-up (complaint in English, language spoken, new/returning patient)
for (const c of ["complaint TEXT", "lang TEXT", "ptype TEXT", "age INTEGER", "bookedBy TEXT", "patientPhone TEXT", "pay TEXT", "created INTEGER", "confirmedAt INTEGER"]) try { db.exec(`ALTER TABLE appointments ADD COLUMN ${c}`); } catch {}   // caregiver booking adds: patient's age, who booked, patient's own phone
try { db.exec("ALTER TABLE patients ADD COLUMN family TEXT"); } catch {}   // family member's phone, told in an emergency
// Stage 7: doctor leave days, slot holds (a slot kept for one patient for a few minutes), the waitlist and rebooking runs
db.exec(`CREATE TABLE IF NOT EXISTS doctor_leave (doctorId TEXT, date TEXT, by TEXT, ts TEXT, PRIMARY KEY (doctorId, date));
CREATE TABLE IF NOT EXISTS holds (id TEXT PRIMARY KEY, doctorId TEXT, date TEXT, time INTEGER, exp INTEGER, owner TEXT);
CREATE TABLE IF NOT EXISTS waitlist (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone TEXT, lang TEXT, doctorId TEXT, dept TEXT, fromDate TEXT, toDate TEXT, created INTEGER, status TEXT, offer TEXT);
CREATE TABLE IF NOT EXISTS rebook_jobs (id TEXT PRIMARY KEY, data TEXT);
CREATE TABLE IF NOT EXISTS payments (token TEXT PRIMARY KEY, appts TEXT, phone TEXT, lang TEXT, ref TEXT, created INTEGER);`);
for (const c of ["receipt TEXT", "paidAt INTEGER"]) try { db.exec(`ALTER TABLE payments ADD COLUMN ${c}`); } catch {}
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_booking_per_slot ON appointments (doctorId, date, time) WHERE status='booked'"); }   // never double book, even if two calls race
catch (e) { console.log("Note: could not add the one-booking-per-slot rule (the database already has a double booking):", e.message); }
const J = JSON.stringify, n = v => v ?? null;
export const saveCall = s => s.forgot ? db.prepare("DELETE FROM calls WHERE id=?").run(s.id) : db.prepare("INSERT OR REPLACE INTO calls VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run(n(s.id), n(s.phone), n(s.p?.name), n(s.lang), s.dir || "inbound", n(s.state), s.urgency || "", n(s.t0), s.last || Date.now(), J(s.transcript || []), J(s.p?.notes || []));
export const recentCalls = k => db.prepare("SELECT id,name,lang,dir,state,urgency,started,last,phone,transcript FROM calls ORDER BY last DESC LIMIT ?").all(k).map(c => ({ ...c, phone: String(c.phone).slice(-4), transcript: JSON.parse(c.transcript || "[]").slice(-30), live: false }));
export const allCallsLite = () => db.prepare("SELECT id,lang,started FROM calls").all();   // impact page counts
export const messageCount = () => db.prepare("SELECT COUNT(*) c FROM messages WHERE status IN ('sent','printed')").get().c;
export const saveEscalation = h => db.prepare("INSERT OR REPLACE INTO escalations VALUES (?,?,?,?,?)").run(h.id, n(h.call), J(h), h.handled ? 1 : 0, h.ts);
export const allEscalations = () => db.prepare("SELECT data FROM escalations ORDER BY ts").all().map(r => JSON.parse(r.data));
export const logMessage = m => db.prepare("INSERT INTO messages (ts,provider,to_phone,body,status,detail) VALUES (?,?,?,?,?,?)").run(new Date().toISOString(), m.provider, m.to, m.body, m.status, m.detail || "");
export const sentSince = (provider, iso) => db.prepare("SELECT COUNT(*) c FROM messages WHERE provider=? AND status IN ('sent','printed') AND ts>=?").get(provider, iso).c;   // for the monthly SMS limit
export const recentMessages = k => db.prepare("SELECT ts,provider,to_phone,body,status,detail FROM messages ORDER BY id DESC LIMIT ?").all(k).map(m => ({ ts: m.ts, provider: m.provider, to: "…" + String(m.to_phone).slice(-4), body: m.body.slice(0, 140), status: m.status, detail: m.detail }));
export const addAudit = e => { try { db.prepare("INSERT INTO audit (ts,call,name,type,detail) VALUES (?,?,?,?,?)").run(e.ts, n(e.call), n(e.name), e.type, J(e.detail ?? null)); } catch {} };
export const recentAudit = k => db.prepare("SELECT ts,call,name,type,detail FROM audit ORDER BY id DESC LIMIT ?").all(k).reverse().map(a => ({ ...a, detail: JSON.parse(a.detail) }));
export function setReminders(list) {
  db.exec("BEGIN"); db.exec("DELETE FROM reminders"); const st = db.prepare("INSERT INTO reminders (data) VALUES (?)");
  for (const r of list.slice(-300)) st.run(J(r)); db.exec("COMMIT");
}
export const getReminders = () => db.prepare("SELECT data FROM reminders ORDER BY id").all().map(r => JSON.parse(r.data));
