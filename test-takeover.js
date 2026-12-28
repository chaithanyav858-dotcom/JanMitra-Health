// Run: npm.cmd test -> staff takeover checks. Starts the real server against a FAKE Sarvam (no paid API), in-memory database, throwaway cache.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fake = createServer((req, res) => {           // fake Sarvam: translation tags the language, voice returns a tiny clip
  let body = ""; req.on("data", d => body += d); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/translate") { const j = JSON.parse(body); return res.end(JSON.stringify({ translated_text: j.target_language_code === "en-IN" ? j.input : `[${j.target_language_code}] ${j.input}` })); }
    if (req.url === "/text-to-speech") return res.end(JSON.stringify({ audios: ["UklGRg=="] }));
    if (req.url === "/speech-to-text-translate") return res.end(JSON.stringify({ transcript: "please send help", language_code: "en-IN" }));
    res.statusCode = 404; res.end("{}");
  });
}).listen(0);
await new Promise(r => fake.on("listening", r));
const PORT = 3000 + Math.floor(Math.random() * 900) + 50, B = `http://localhost:${PORT}`, cache = mkdtempSync(join(tmpdir(), "jm-cache-"));
const srv = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), DB_FILE: ":memory:", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off",
  SARVAM_API_URL: `http://localhost:${fake.address().port}`, CACHE_DIR: cache, SMS_PROVIDER: "console", STAFF_CONTACTS: "", STAFF_PHONE: "", PUBLIC_URL: "", HIDE_LATER: "", AMBULANCE_DEMO: "", TWILIO_SID: "", UPI_ID: "", PAYMENT_DEMO: "" }, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; srv.stdout.on("data", d => log += d); srv.stderr.on("data", d => log += d);
for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(r => setTimeout(r, 150)); } }

const jar = {}, H = who => ({ "Content-Type": "application/json", ...(jar[who] ? { Cookie: jar[who] } : {}) });
const post = async (u, b, who) => { const r = await fetch(B + u, { method: "POST", headers: H(who), body: JSON.stringify(b) }); const c = r.headers.get("set-cookie"); if (c && who) jar[who] = c.split(";")[0]; return r.status === 200 ? r.json() : { status: r.status, ...(await r.json().catch(() => ({}))) }; };
const get = async (u, who) => (await fetch(B + u, { headers: H(who) })).json();
await post("/api/login", { name: "Asha", password: "pw" }, "asha"); await post("/api/login", { name: "Ravi", password: "pw" }, "ravi");
const s = await post("/api/start", { phone: "9811111111" }); const sid = s.sid;
await post("/api/turn", { sid, text: "2" }); await post("/api/turn", { sid, text: "Kannada" }); await post("/api/turn", { sid, text: "Ramesh" });
const call = () => get("/api/supervisor/state", "asha").then(d => d.calls.find(c => c.id === sid));

const T = [
  ["demo button: the AI call rings only for that number, needs staff login, sends no SMS, and the caller can confirm", async () => {
    const b = await post("/api/start", { phone: "9844444444" }); for (const x of ["2", "English", "Meena", "new patient", "no", "book an appointment", "skin rash", "next saturday", "first", "yes"]) await post("/api/turn", { sid: b.sid, text: x });
    const none = await post("/api/test-reminders/call", { phone: "9844444444" }), wrong = await post("/api/test-reminders/call", { phone: "9855555555" }, "asha"); log = "";
    const ok = await post("/api/test-reminders/call", { phone: "98444 44444" }, "asha"), ring = p => get("/api/outbound/ringing?phone=" + p), other = await ring("9855555555"), mine = await ring("9844444444");
    const a = await post("/api/outbound/answer", { id: mine.call?.id }), d = await post("/api/turn", { sid: a.sid, text: "1" });
    return none.status === 401 && !wrong.ok && ok.ok && !other.call && mine.call.name === "Meena" && /reminder that you have an appointment/.test(a.text) && /1 to confirm/.test(a.keyHint) && /confirmed/.test(d.text) && d.done && !/reminder: your appointment/.test(log); }],
  ["a call still choosing its language cannot be taken over; staff must be logged in", async () => {
    const x = await post("/api/start", { phone: "9822222222" }), a = await post("/api/supervisor/takeover", { call: x.sid }, "asha"), b = await post("/api/supervisor/takeover", { call: sid });
    return a.status === 404 && b.status === 401; }],
  ["take over: the AI stops, the caller hears the staff greeting in their language", async () => {
    const r = await post("/api/supervisor/takeover", { call: sid }, "asha"), m = await get("/api/staff-msgs?sid=" + sid);
    return r.ok && m.takeover === "Asha" && m.clips.length > 0 && /^\[kn-IN\] Hello, I am Asha from the hospital/.test(m.text) && (await call()).takeover === "Asha"; }],
  ["staff type English; the caller hears it in Kannada, once", async () => {
    const r = await post("/api/supervisor/say", { call: sid, text: "Is your father breathing?" }, "asha"), m = await get("/api/staff-msgs?sid=" + sid), again = await get("/api/staff-msgs?sid=" + sid);
    return r.ok && /\[kn-IN\] Is your father breathing\?/.test(m.text) && again.clips.length === 0; }],
  ["staff can speak instead of typing (speech is turned into text, then into the caller's language)", async () => {
    const r = await post("/api/supervisor/say", { call: sid, audio: "UklGRg==", mime: "audio/webm" }, "asha"), m = await get("/api/staff-msgs?sid=" + sid);
    return r.ok && r.heard === "please send help" && /\[kn-IN\] please send help/.test(m.text); }],
  ["the caller's words reach staff in English, and the AI does not answer", async () => {
    const r = await post("/api/turn", { sid, text: "yes he is breathing slowly" }), c = await call();
    return r.wait && r.takeover === "Asha" && !r.clips && c.transcript.some(t => t.who === "caller" && /breathing slowly/.test(t.text)) && c.transcript.some(t => t.who === "staff" && t.by === "Asha"); }],
  ["silence during a takeover never sets off the 'caller went silent' alarm", async () => {
    for (let i = 0; i < 4; i++) await post("/api/turn", { sid, silent: true }); return (await call()).state !== "ESCALATED"; }],
  ["another staff member cannot take over or speak on Asha's call", async () => {
    const a = await post("/api/supervisor/takeover", { call: sid }, "ravi"), b = await post("/api/supervisor/say", { call: sid, text: "hi" }, "ravi");
    return !a.ok && /Asha/.test(a.reason) && b.status === 409; }],
  ["safety still runs: emergency words during a takeover record a HIGH escalation, accepted by the staff on the line", async () => {
    await post("/api/turn", { sid, text: "now he has chest pain and is sweating" }); const d = await get("/api/supervisor/state", "asha"), c = d.calls.find(x => x.id === sid), h = d.escalations.find(e => e.call === sid);
    return c.state === "ESCALATED" && h && h.urgency === "HIGH" && h.acceptedBy === "Asha"; }],
  ["hand back: the caller is told, and the AI answers again", async () => {
    const r = await post("/api/supervisor/handback", { call: sid }, "asha"), m = await get("/api/staff-msgs?sid=" + sid);
    const t2 = await post("/api/turn", { sid, text: "thank you" });
    return r.ok && /back with the hospital's AI assistant/.test(m.text) && m.takeover === null && !(await call()).takeover && !t2.wait && t2.clips?.length > 0; }],
];
let ok = 0;
for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { console.log("   error:", e.message); } if (r) ok++; console.log(r ? "PASS" : "FAIL", name); }
console.log(`\nStaff takeover: ${ok}/${T.length}`);
srv.kill(); fake.close(); try { rmSync(cache, { recursive: true, force: true }); } catch {}
if (ok !== T.length) console.log(log.split("\n").filter(l => /ERROR|error/i.test(l)).slice(0, 8).join("\n"));
process.exit(ok === T.length ? 0 : 1);
