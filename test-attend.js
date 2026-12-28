// Run: npm.cmd test -> "Are you coming today?" checks. In-memory database, fake clock, fake SMS and calls, then the real server against a FAKE Sarvam.
process.env.DB_FILE = ":memory:"; delete process.env.ATTENDANCE_CHECK; delete process.env.ATTENDANCE_HOURS; delete process.env.REBOOK_RING_SECONDS;
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const H = await import("./hospital.js"), AT = await import("./attend.js"), RB = await import("./rebook.js"), flow = await import("./flow.js"), { db } = await import("./db.js");
const show = console.log; console.log = () => {};      // the audit lines would hide the results
const at = (d, h, m = 0) => new Date(2027, 0, d, h, m).getTime(), DAY = d => `2027-01-${String(d).padStart(2, "0")}`;   // Monday 4 January 2027
let t = at(1, 12), sms = [], calls = [], told = [], cancelled = [], offers = [], smsResult = "sent"; H.setClock(() => t);
AT.setup({ sms: async (a, r) => { sms.push({ id: a.id, text: AT.smsText(a, true), r }); return smsResult; }, call: a => calls.push(a.id), cancelled: a => { cancelled.push(a.id); flow.unschedule(a.id); }, tell: (a, was) => told.push([a.id, was]), log: () => {} });
RB.setup({ contact: o => offers.push(o), notify: () => {}, log: () => {} });
let n = 0; const reset = () => { for (const x of ["appointments", "attendance", "waitlist", "holds", "patients"]) db.exec("DELETE FROM " + x); sms = []; calls = []; told = []; cancelled = []; offers = []; smsResult = "sent"; t = at(1, 12); flow.reminders.length = 0; };
const book = (time, x = {}) => { const r = H.book_appointment({ name: "Ramesh", phone: "+91980000" + String(1000 + ++n), doctorId: "d1", date: DAY(4), time, lang: "kn-IN", ...x }); if (!r.ok) throw new Error(r.reason); return r.appt; };
const go = (d, h, m) => { t = at(d, h, m); AT.tick(); }, settle = () => new Promise(r => setTimeout(r, 5));
const ring = a => { AT.answered(a.id); const s = flow.newSession(a.phone); Object.assign(s, { id: "c" + a.id, lang: "en-IN" }); s.p.name = AT.manager(a); return [s, flow.startAttendCall(s, a.id)]; };
const st = a => AT.get(a.id)?.status, live = a => H.get_appointment({ id: a.id }).status;
const toCall = () => { const a = book(720); go(4, 9, 0); go(4, 9, 31); return a; };

const T = [
  ["asks by SMS 3 hours before, once, and says who, when and which doctor", () => {
    const a = book(720); go(4, 8, 55); const early = sms.length; go(4, 9, 0); go(4, 9, 1); return early === 0 && sms.length === 1 && /appointment with Dr\. Anita Rao today at 12 PM\. Are you coming\?/.test(sms[0].text) && calls.length === 0 && st(a) === "asked"; }],
  ["an early appointment is asked about the evening before, never at 6 in the morning", () => {
    book(540); go(3, 17, 59); const b = sms.length; go(3, 18, 0); return b === 0 && sms.length === 1 && /tomorrow at 9 AM/.test(sms[0].text); }],
  ["someone who booked the same day, or confirmed a few hours ago, is not asked again", () => {
    t = at(4, 8, 0); book(720); const b = (t = at(1, 12), book(750)); t = at(4, 7, 0); H.confirm_appointment({ id: b.id }); go(4, 9, 31); return sms.length === 0; }],
  ["confirmed on the reminder call the day before: still asked on the day", () => { const a = book(720); t = at(3, 12); H.confirm_appointment({ id: a.id }); go(4, 9, 0); return sms.length === 1; }],
  ["no answer for 30 minutes: the AI calls once", () => { toCall(); AT.tick(); return calls.length === 1; }],
  ["the SMS failed: the AI calls straight away", async () => { smsResult = "failed"; book(720); go(4, 9, 0); await settle(); go(4, 9, 1); return calls.length === 1; }],
  ["nobody picks up: the appointment STAYS booked, and staff see it", () => {
    const a = toCall(); go(4, 9, 33); go(4, 11, 0); const v = AT.staffView(); return st(a) === "no_answer" && live(a) === "booked" && cancelled.length === 0 && v.todo.length === 1 && v.todo[0].name === "Ramesh" && v.counts.no_answer === 1; }],
  ["server started late: asks if there is time, and does not bother people just before the appointment", () => { book(720); go(4, 11, 20); const late = sms.length; reset(); book(720); go(4, 10, 0); return late === 0 && sms.length === 1; }],
  ["the call says who is calling and that it is AI, then asks", () => { const [, say] = ring(toCall()); return /AI assistant/.test(say) && /This call is saved/.test(say) && /today at 12 PM\. Are you coming\? Press 1 for yes, or 2 for no\./.test(say); }],
  ["call, 1 or 'yes I am coming': confirmed and done", () => { for (const w of ["1", "yes I am coming", "I am on the way"]) { reset(); const a = toCall(), [s] = ring(a), r = flow.handle(s, w); if (!/Thank you/.test(r) || !s.done || st(a) !== "yes" || !H.get_appointment({ id: a.id }).confirmed) return false; } return true; }],
  ["call, 'I will be late': coming, and staff see 'may be late'", () => { const a = toCall(), [s] = ring(a), r = flow.handle(s, "I will be a little late"); return /may be late/.test(r) && AT.label(a).label === "Coming, may be late"; }],
  ["call, one 'no' cancels nothing", () => { for (const w of ["2", "no", "I am not coming", "I can't come"]) { reset(); const a = toCall(), [s] = ring(a), r = flow.handle(s, w); if (!/another day/.test(r) || live(a) !== "booked" || s.done) return false; } return true; }],
  ["call, no and then cancel: cancelled, reminders removed, and the waiting patient is offered the time", () => {
    const a = book(720); RB.join({ name: "Sita", phone: "9800009999", doctorId: "d1" }); go(4, 9, 0); go(4, 9, 31); const [s] = ring(a); flow.handle(s, "no"); const r = flow.handle(s, "2");
    return /is cancelled/.test(r) && s.done && live(a) === "cancelled" && cancelled[0] === a.id && offers.length === 1 && offers[0].name === "Sita" && /12 PM/.test(offers[0].slot); }],
  ["call, no and then another day: moved, not cancelled", () => {
    const a = toCall(), [s] = ring(a); flow.handle(s, "no"); const r1 = flow.handle(s, "1"); flow.handle(s, "Wednesday"); flow.handle(s, "10 am"); if (s.step === "rescheduleConfirm") flow.handle(s, "yes"); const x = H.get_appointment({ id: a.id });
    return /Which new date/.test(r1) && x.status === "booked" && x.date !== DAY(4) && AT.staffView().todo.length === 0; }],
  ["call, said no and hung up: still booked, staff decide", () => { const a = toCall(), [s] = ring(a); flow.handle(s, "no"); AT.callEnded(a.id); return live(a) === "booked" && st(a) === "no" && AT.staffView().todo[0].why === "Said not coming"; }],
  ["call, unclear words change nothing; hanging up goes to staff", () => { const a = toCall(), [s] = ring(a), r = flow.handle(s, "the weather is hot"); AT.callEnded(a.id); return /Are you coming\?/.test(r) && live(a) === "booked" && st(a) === "no_answer"; }],
  ["an emergency said on this call alerts staff before anything else", () => { const a = toCall(), [s] = ring(a), r = flow.handle(s, "no, he has chest pain and cannot breathe"); return s.state === "ESCALATED" && s.urgency === "HIGH" && /112/.test(r) && live(a) === "booked"; }],
  ["family booking: the caregiver is asked about the patient", () => { const a = book(720, { name: "Lakshmi", bookedBy: "Suresh, son" }); go(4, 9, 0); go(4, 9, 31); const [, say] = ring(a); return /Lakshmi has an appointment/.test(sms[0].text) && /^Hello Suresh/.test(say) && /Is Lakshmi coming\?/.test(say); }],
  ["Free this slot: only for 'no' or 'no answer', and the patient is told why", () => {
    const a = toCall(), before = AT.free(a.id, "Asha"); go(4, 9, 33); const r = AT.free(a.id, "Asha"), again = AT.free(a.id, "Asha"); return !before.ok && r.ok && !again.ok && live(a) === "cancelled" && told[0][1] === "no_answer" && AT.staffView().counts.freed === 1; }],
  ["Free this slot is refused once the patient says they are coming", () => { const a = toCall(); go(4, 9, 33); AT.answer(a.id, "yes", "sms link"); return !AT.free(a.id, "Asha").ok && live(a) === "booked"; }],
  ["staff phoned them: 'They are coming' takes them off the list", () => { const a = toCall(); go(4, 9, 33); return AT.came(a.id, "Asha").ok && AT.staffView().todo.length === 0 && st(a) === "yes"; }],
  ["paid and then cancelled: staff are told to return the money", () => { const a = toCall(); db.prepare("UPDATE appointments SET pay='paid' WHERE id=?").run(a.id); go(4, 9, 33); AT.free(a.id, "Asha"); return AT.staffView().refunds.length === 1; }],
  ["the Yes/No page: wrong links show nothing, 'cancel' needs 'no' first, and it stops after the appointment", () => {
    const a = book(720); go(4, 9, 0); const k = sms[0].r.token, one = AT.page(k), jump = AT.answer(a.id, "cancel", "x"); t = at(4, 12, 1); return AT.page("abc") === null && AT.page("0".repeat(24)) === null && one.status === "ask" && !jump.ok && AT.page(k).status === "closed" && !AT.answer(a.id, "yes", "x").ok; }],
  ["answered on the page: no call afterwards", () => { const a = book(720); go(4, 9, 0); AT.answer(a.id, "yes", "sms link"); go(4, 9, 40); return calls.length === 0; }],
  ["moved to another time while waiting: the old question is dropped", () => { const a = book(720); go(4, 9, 0); H.reschedule_appointment({ id: a.id, date: DAY(6), time: 600 }); go(4, 9, 31); return calls.length === 0 && AT.label(H.get_appointment({ id: a.id })) === null; }],
  ["ATTENDANCE_CHECK=off stops the questions", () => { process.env.ATTENDANCE_CHECK = "off"; book(720); go(4, 9, 0); delete process.env.ATTENDANCE_CHECK; return sms.length === 0; }],
  ["a demo call sends no SMS, and the real question still comes later", () => { const a = book(720); t = at(2, 10); AT.askNow(a); const d = calls.length === 1 && sms.length === 0; AT.answer(a.id, "yes", "call"); go(4, 9, 0); return d && sms.length === 1; }],
];

// ---------- the real server ----------
const fake = createServer((q, r) => { let b = ""; q.on("data", d => b += d); q.on("end", () => { r.setHeader("Content-Type", "application/json");
  if (q.url === "/translate") { const j = JSON.parse(b); return r.end(JSON.stringify({ translated_text: j.target_language_code === "en-IN" ? j.input : `[${j.target_language_code}] ${j.input}` })); }
  if (q.url === "/text-to-speech") return r.end(JSON.stringify({ audios: ["UklGRg=="] })); r.statusCode = 404; r.end("{}"); }); }).listen(0); await new Promise(r => fake.on("listening", r));
const PORT = 8100 + Math.floor(Math.random() * 1500), B = `http://localhost:${PORT}`, cache = mkdtempSync(join(tmpdir(), "jm-cache-"));
const srv = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), DB_FILE: ":memory:", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off", SARVAM_API_URL: `http://localhost:${fake.address().port}`, CACHE_DIR: cache,
  SMS_PROVIDER: "console", STAFF_CONTACTS: "", STAFF_PHONE: "", PUBLIC_URL: "", HIDE_LATER: "", AMBULANCE_DEMO: "", TWILIO_SID: "", UPI_ID: "", PAYMENT_DEMO: "", ATTENDANCE_CHECK: "off" }, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", d => log += d); srv.stderr.on("data", d => log += d);
for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
let cookie = ""; const post = async (u, b, staff) => { const r = await fetch(B + u, { method: "POST", headers: { "Content-Type": "application/json", ...(staff ? { Cookie: cookie } : {}) }, body: JSON.stringify(b) }); if (/login/.test(u)) cookie = r.headers.get("set-cookie").split(";")[0]; return { http: r.status, ...(await r.json()) }; };
const get = async (u, staff) => { const r = await fetch(B + u, { headers: staff ? { Cookie: cookie } : {} }); return { http: r.status, ...(await r.json()) }; };
await post("/api/login", { name: "Asha", password: "pw" });
const visit = async phone => { const { sid } = await post("/api/start", { phone }); for (const text of ["2", "Kannada", "Ramesh", "new patient", "no", "book an appointment", "skin rash", "next saturday", "first", "yes"]) await post("/api/turn", { sid, text }); await post("/api/end", { sid }); };
const ringing = p => get("/api/outbound/ringing?phone=" + p);
T.push(
  ["server: the demo button needs staff login, rings only that number, sends no SMS; no then cancel removes it from the doctor's list", async () => {
    await visit("9833333331"); log = ""; const none = await post("/api/staff/attendance/demo", { phone: "9833333331" }), wrong = await post("/api/staff/attendance/demo", { phone: "9833333339" }, true), ok = await post("/api/staff/attendance/demo", { phone: "9833333331" }, true);
    const c = (await ringing("9833333331")).call, other = (await ringing("9833333339")).call, quiet = !/\[SMS/.test(log), a = await post("/api/outbound/answer", { id: c.id }), n1 = await post("/api/turn", { sid: a.sid, text: "2" }), mid = await get("/api/doctor/appointments", true), n2 = await post("/api/turn", { sid: a.sid, text: "2" }), end = await get("/api/doctor/appointments", true);
    return none.http === 401 && !wrong.ok && ok.ok && !other && quiet && /\[kn-IN\].*Are you coming/.test(a.text) && /1 for yes/.test(a.keyHint) && /another day/.test(n1.keyHint) && mid.appointments.some(x => x.name === "Ramesh" && x.attend?.status === "no") && /is cancelled/.test(n2.text) && n2.done && !end.appointments.some(x => x.name === "Ramesh"); }],
  ["server: declined call shows on the staff list, and Free this slot sends one SMS and frees it", async () => {
    await visit("9833333332"); await post("/api/staff/attendance/demo", { phone: "9833333332" }, true); await post("/api/outbound/decline", { id: (await ringing("9833333332")).call.id });
    const closed = await get("/api/staff/attendance"), v = await get("/api/staff/attendance", true), id = v.todo[0]?.id, no = await post("/api/staff/attendance/free", { id }); log = ""; const f = await post("/api/staff/attendance/free", { id }, true); await new Promise(r => setTimeout(r, 200));
    return closed.http === 401 && no.http === 401 && v.todo[0].why === "Declined the call" && f.ok && (log.match(/\[SMS to/g) || []).length === 1 && (await get("/api/staff/attendance", true)).todo.length === 0; }],
  ["server: a wrong page link gives 404 and no details", async () => (await get("/api/coming/" + "a".repeat(24))).http === 404 && (await post("/api/coming", { token: "x", answer: "cancel" })).http === 404],
);
let ok = 0;
for (const [name, f] of T) { let r = false; reset(); try { r = await f(); } catch (e) { show("   error:", e.message); } if (r) ok++; show(r ? "PASS" : "FAIL", name); }
show(`\nAre you coming today: ${ok}/${T.length}`);
srv.kill(); fake.close(); await new Promise(r => setTimeout(r, 200)); try { rmSync(cache, { recursive: true, force: true }); } catch {}
process.exit(ok === T.length ? 0 : 1);
