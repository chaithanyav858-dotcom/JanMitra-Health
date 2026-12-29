// Run: npm.cmd test -> voice speed and voice failure checks. Starts the real server against a FAKE Sarvam (no paid API), in-memory database, throwaway cache.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mode = "ok", heard = "", hits = 0, busy = 0;   // mode: ok | broke (402, no credits) | busy (the next few voice requests get 429)
const voices = [], fake = createServer((req, res) => {
  let body = ""; req.on("data", d => body += d); req.on("end", () => {
    hits++; res.setHeader("Content-Type", "application/json");
    if (mode === "broke") { res.statusCode = 402; return res.end('{"error":{"message":"No credits available.","code":"insufficient_quota_error"}}'); }
    if (req.url === "/translate") return res.end(JSON.stringify({ translated_text: JSON.parse(body).input }));
    if (req.url === "/text-to-speech") { if (busy > 0) { busy--; res.statusCode = 429; return res.end("{}"); } voices.push(JSON.parse(body).text); return res.end(JSON.stringify({ audios: ["UklGRg=="] })); }
    if (req.url === "/speech-to-text-translate") return res.end(JSON.stringify({ transcript: heard, language_code: "kn-IN" }));
    res.statusCode = 404; res.end("{}");
  });
}).listen(0);
await new Promise(r => fake.on("listening", r));
const dirs = [], procs = [];
async function server(env = {}) {                          // a fresh server for the "no credits" checks, so the one-minute rest does not touch the others
  const PORT = 4000 + Math.floor(Math.random() * 4000), B = `http://localhost:${PORT}`, cache = mkdtempSync(join(tmpdir(), "jm-cache-")); dirs.push(cache);
  const p = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), DB_FILE: ":memory:", LOG_PRIVATE: "1", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off",
    SARVAM_API_URL: `http://localhost:${fake.address().port}`, CACHE_DIR: cache, SMS_PROVIDER: "console", STAFF_CONTACTS: "", STAFF_PHONE: "", PUBLIC_URL: "", HIDE_LATER: "", AMBULANCE_DEMO: "", TWILIO_SID: "", UPI_ID: "", PAYMENT_DEMO: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const o = { p, log: "", exited: false }; procs.push(p); p.stdout.on("data", d => o.log += d); p.stderr.on("data", d => o.log += d); p.on("exit", () => o.exited = true);
  for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
  o.post = async (u, b) => { const r = await fetch(B + u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }); return { http: r.status, ...(await r.json().catch(() => ({}))) }; };
  o.call = async (phone, ...says) => { const { sid } = await o.post("/api/start", { phone }); let r; for (const text of says) r = await o.post("/api/turn", { sid, text }); return { sid, r, say: b => o.post("/api/turn", { sid, ...b }) }; };
  return o;
}
const A = await server(), noise = { audio: Buffer.from("x").toString("base64"), mime: "audio/webm" };

const T = [
  ["no pauses: a new first piece has 22+ letters unless the next one is already saved, and the second is ready before the first ends", async () => {
    const c = await A.call("9811111111", "2", "Kannada", "Suresh", "returning patient", "book an appointment", "I have fever"), said = [];
    for (const text of ["Dr. Anita Rao", "Wednesday", "11", "yes"]) { const before = new Set(voices), r = await c.say({ text }); await new Promise(z => setTimeout(z, 80)); said.push({ r, before }); }
    return said.every(({ r, before }) => { const [a, b] = r.clips.map(x => x.text), fresh = t => !before.has(t);
      return r.clips.length && r.clips.every(x => x.text.length <= 480) && (!fresh(a) || a.length >= 22 || !b || !fresh(b)) && (!b || !fresh(b) || 350 + 20 * b.length <= (fresh(a) ? 350 + 20 * a.length : 0) + 65 * a.length); }); }],
  ["nothing is lost or reordered when sentences are cut and joined", async () => {
    const c = await A.call("9811111112", "2", "Kannada", "Suresh", "returning patient", "book an appointment", "I have fever", "Dr. Anita Rao"), r = await c.say({ text: "Wednesday" });
    return r.clips.map(x => x.text).join(" ") === r.text && /Dr\. Anita Rao is available from .*\. You can come at .*\. Which time suits you\?$/.test(r.text); }],
  ["a noise that stops the AI: it carries on, and it is not counted as a wrong answer or a silence", async () => {
    heard = ""; const c = await A.call("9811111113", "2", "Kannada", "Suresh"), rs = []; for (let i = 0; i < 4; i++) rs.push(await c.say({ ...noise, barge: true })); const r = await c.say({ text: "returning patient" });
    return rs.every(x => x.resume && !x.clips) && /How can I help/.test(r.text); }],
  ["a noise during the main menu does not alert staff either", async () => {
    heard = ""; const c = await A.call("9811111114"); const a = await c.say({ ...noise, barge: true }), b = await c.say({ ...noise, barge: true }), d = await c.say({ text: "2" }); return a.resume && b.resume && /language/.test(d.text); }],
  ["words spoken over the AI are still obeyed at once: an emergency alerts staff", async () => {
    heard = "my father has chest pain and cannot breathe"; const c = await A.call("9811111115", "2", "Kannada", "Suresh"), r = await c.say({ ...noise, barge: true }); return !r.resume && /112/.test(r.text) && !!r.share; }],
  ["real silence is still reported: three in a row alerts staff", async () => {
    heard = ""; const c = await A.call("9811111116", "2", "Kannada", "Suresh"); let r; for (let i = 0; i < 3; i++) r = await c.say({ silent: true }); return !!r.share; }],
  ["the per-minute limit: one refusal is retried quickly and the voice still comes", async () => {
    busy = 1; const t = Date.now(), r = await A.post("/api/tts", { text: "A sentence nobody has said before.", lang: "en-IN" }); return !!r.audio && Date.now() - t < 1500; }],
  ["the per-minute limit lasting longer: gives up within 2 seconds instead of a long silence", async () => {
    busy = 99; const t = Date.now(), r = await A.post("/api/tts", { text: "Another sentence nobody has said before.", lang: "en-IN" }); busy = 0; return r.http === 200 && !r.audio && Date.now() - t < 2000; }],
  ["credits finished in the middle of a call: the server stays up, answers fast, and the call goes on", async () => {
    const Z = await server(), c = await Z.call("9811111117", "2", "Kannada", "Suresh"); mode = "broke"; const t = Date.now(), r = await c.say({ text: "returning patient" }), q = await c.say({ text: "book an appointment" });
    const n = hits; for (let i = 0; i < 5; i++) await Z.post("/api/tts", { text: "New sentence number " + i, lang: "en-IN" });
    const key = await c.say({ text: "#" }); T.z = { Z }; const quick = Date.now() - t < 1500;
    return quick && r.clips.length && /health problem/.test(q.text) && q.basicVoice && hits === n && /112/.test(key.text) && !!key.share && !Z.exited && (Z.log.match(/CREDITS ARE FINISHED/g) || []).length === 1; }],
  ["credits finished: speech cannot be understood, so after two tries a person is asked to call back", async () => {
    const c = await T.z.Z.call("9811111118", "2", "English", "Suresh"), a = await c.say(noise), b = await c.say(noise); mode = "ok"; return a.http === 200 && /say it again/.test(a.text) && b.http === 200 && /staff/i.test(b.text) && /speech service is down/.test(T.z.Z.log); }],
  ["SMS: a family number that is also a staff number gets one emergency SMS, not two", async () => {
    const Z = await server({ STAFF_CONTACTS: "Asha:9800000001" }), go = async family => { Z.log = ""; const { sid } = await Z.post("/api/start", { phone: "98111111" + family.slice(-2), family }); await Z.post("/api/turn", { sid, text: "1" }); await new Promise(z => setTimeout(z, 400)); return (Z.log.match(/\[SMS to/g) || []).length; };
    return await go("9800000001") === 1 && await go("9800000002") === 2; }],
  ["SMS: near the monthly limit, summaries stop but emergency alerts still go out", async () => {
    const Z = await server({ STAFF_CONTACTS: "Asha:9800000001", SMS_MONTHLY_LIMIT: "5", SMS_RESERVE: "5" }), c = await Z.call("9811111121", "2", "English", "Suresh"); await Z.post("/api/end", { sid: c.sid }); const quiet = !/\[SMS to/.test(Z.log) && /kept for emergencies/.test(Z.log);
    const e = await Z.call("9811111122", "1"); await new Promise(z => setTimeout(z, 400)); return quiet && /\[SMS to[^\]]*0001\]/.test(Z.log); }],
  ["the call page: asks for every piece at once, resumes after a noise, and never hangs on a missing voice", () => {
    const h = readFileSync("public/index.html", "utf8"); return /clips\.forEach\(getAudio\)/.test(h) && /r\.resume/.test(h) && /setTimeout\(\(\)=>\{try\{speechSynthesis\.cancel\(\)/.test(h); }],
];
let ok = 0;
for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { console.log("   error:", e.message); } if (r) ok++; console.log(r ? "PASS" : "FAIL", name); }
console.log(`\nVoice speed and failures: ${ok}/${T.length}`);
procs.forEach(p => p.kill()); fake.close(); await new Promise(r => setTimeout(r, 200)); for (const d of dirs) try { rmSync(d, { recursive: true, force: true }); } catch {}
process.exit(ok === T.length ? 0 : 1);
