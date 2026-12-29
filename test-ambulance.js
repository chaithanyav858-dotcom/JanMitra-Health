// Run: npm.cmd test -> ambulance agency (demo) checks. Rules with a fake clock, then the real server against a FAKE Sarvam (no paid API, no SMS).
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as A from "./ambulance.js";

process.env.AMBULANCE_DEMO_SPEED = "10";
const T0 = Date.parse("2026-12-28T10:00:00Z"), P = { lat: 13.13, lng: 77.57, acc: 20 };
const mk = (x = {}) => ({ id: "H1", urgency: "HIGH", reason: "Trouble breathing", ...x });

const fake = createServer((req, res) => {
  let body = ""; req.on("data", d => body += d); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/translate") { const j = JSON.parse(body); return res.end(JSON.stringify({ translated_text: j.target_language_code === "en-IN" ? j.input : `[${j.target_language_code}] ${j.input}` })); }
    if (req.url === "/text-to-speech") return res.end(JSON.stringify({ audios: ["UklGRg=="] }));
    res.statusCode = 404; res.end("{}");
  });
}).listen(0);
await new Promise(r => fake.on("listening", r));
const cache = mkdtempSync(join(tmpdir(), "jm-cache-")), dirs = [cache]; let log = "";
async function server(extra) {
  const PORT = 11000 + Math.floor(Math.random() * 3000), B = `http://localhost:${PORT}`;
  const p = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), DB_FILE: ":memory:", LOG_PRIVATE: "1", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off", SARVAM_API_URL: `http://localhost:${fake.address().port}`,
    CACHE_DIR: cache, SMS_PROVIDER: "console", STAFF_CONTACTS: "", STAFF_PHONE: "", PUBLIC_URL: "", HIDE_LATER: "", TWILIO_SID: "", UPI_ID: "", PAYMENT_DEMO: "", ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", d => log += d); p.stderr.on("data", d => log += d);
  for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
  const jar = {}, H = who => ({ "Content-Type": "application/json", ...(jar[who] ? { Cookie: jar[who] } : {}) });
  const post = async (u, b, who) => { const r = await fetch(B + u, { method: "POST", headers: H(who), body: JSON.stringify(b) }), c = r.headers.get("set-cookie"); if (c && who) jar[who] = c.split(";")[0]; return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  const get = async (u, who) => { const r = await fetch(B + u, { headers: H(who), redirect: "manual" }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  return { p, post, get };
}
const [on, off] = await Promise.all([server({ AMBULANCE_DEMO: "1", AMBULANCE_PASSWORD: "amb" }), server({ AMBULANCE_DEMO: "", AMBULANCE_PASSWORD: "" })]);
const { post, get } = on;
await post("/api/login", { name: "Asha", password: "pw" }, "asha"); await post("/api/ambulance/login", { name: "Desk", password: "amb" }, "desk");
const start = async (srv, phone, ...say) => { const { sid } = await srv.post("/api/start", { phone }); let r; for (const text of ["2", "Kannada", "Ramesh", ...say]) r = await srv.post("/api/turn", { sid, text }); return { sid, r }; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const heard = async sid => { for (let i = 0; i < 20; i++) { const m = await get("/api/staff-msgs?sid=" + sid); if (m.text) return m.text; await wait(100); } return ""; };
const req = async id => (await get("/api/ambulance/state", "desk")).requests.find(x => x.id === id), escOf = async id => (await get("/api/supervisor/state", "asha")).escalations.find(x => x.id === id);
let c1, c2;

const T = [
  ["only a HIGH emergency goes to the agency by itself; self-harm is left to staff", () => A.auto(mk()) && !A.auto(mk({ urgency: "MEDIUM" })) && !A.auto(mk({ reason: 'Suicidal words / self-harm: "want to die"' })) && !A.auto(mk({ reason: 'self-harm: "x"' }))],
  ["the nearest free ambulance is sent; a busy one is not sent twice; none left is said honestly", () => { const L = [1, 2, 3, 4].map(i => { const h = mk({ id: "H" + i }); A.request(h, "auto", T0); return h; });
    const r = L.map(h => A.accept(h, L, T0 + 5000)); return L.slice(0, 3).map(h => h.amb.vehicle).join() === "Ambulance 1,Ambulance 2,Ambulance 3" && !r[3].ok && /busy/.test(r[3].reason) && L[3].amb.state === "requested"; }],
  ["the ambulance moves towards the patient, follows a new position, and arrives there", () => { const h = mk({ loc: P }); A.request(h, "auto", T0); A.accept(h, [h], T0);
    const a = A.position(h, T0), b = A.position(h, T0 + 15000); h.loc = { lat: 13.135, lng: 77.57, acc: 20 }; const e = A.position(h, T0 + 600000);
    return Math.abs(a.left - 1600) < 20 && b.left < a.left && b.left > 0 && e.left === 0 && Math.abs(e.lat - 13.135) < 1e-9; }],
  ["without a location it does not move or give a time; it starts when the location arrives", () => { const h = mk(); A.request(h, "auto", T0); A.accept(h, [h], T0); const none = A.position(h, T0 + 9000), s = A.status(h, T0 + 9000), t = A.callerText(h, T0 + 9000);
    h.loc = P; A.located(h, T0 + 60000); return none === null && s.etaMin === null && !/minute/.test(t) && /where you are/.test(t) && A.position(h, T0 + 60000).left > 1500 && /about \d+ minutes/.test(A.callerText(h, T0 + 60000)); }],
  ["no answer from the agency for a minute: staff are told to call 108 or 112", () => { const h = mk(); A.request(h, "auto", T0); return !A.status(h, T0 + 50000).warn && A.status(h, T0 + 61000).warn && /108 or 112/.test(A.status(h, T0 + 61000).label); }],
  ["steps cannot be skipped or repeated", () => { const h = mk({ loc: P }); A.request(h, "auto", T0); const x = [A.arrived(h, "d").ok, A.done(h, "d").ok, A.request(h, "x").ok]; A.accept(h, [h], T0); const y = A.accept(h, [h], T0).ok;
    return !x.some(Boolean) && !y && A.arrived(h, "d").ok && !A.cancel(h, "s").ok && A.done(h, "d").ok && !A.done(h, "d").ok; }],
  ["the caller is told about a cancelled ambulance only if one was coming", () => { const a = mk(), b = mk({ loc: P }); A.request(a, "x", T0); A.cancel(a, "s"); A.request(b, "x", T0); A.accept(b, [b], T0); A.cancel(b, "s"); return A.callerText(a) === null && /cancelled/.test(A.callerText(b)) && /112/.test(A.callerText(b)); }],

  ["an emergency call reaches the agency at once, before any staff member accepts", async () => { c1 = await start(on, "9811111111", "my father cannot breathe"); const s = await get("/api/ambulance/state", "desk"), q = s.requests[0]; c1.id = q?.id;
    return s.requests.length === 1 && q.state === "requested" && q.name === "Ramesh" && /breath/i.test(q.problem) && q.lang === "kn-IN" && /9811111111/.test(q.phone) && c1.r.share?.amb === true && !(await escOf(q.id)).acceptedBy; }],
  ["the live location from the caller's page reaches the agency directly, and every update too", async () => { const { id, t } = c1.r.share; await post("/api/location", { id, t, lat: 13.13, lng: 77.57, acc: 30 }); const a = await req(id);
    await post("/api/location", { id, t, lat: 13.1312, lng: 77.57, acc: 12 }); const b = await req(id); return a.loc.lat === 13.13 && a.loc.acc === 30 && b.loc.lat === 13.1312 && b.loc.acc === 12; }],
  ["the agency sees no transcript, tracking key or staff details", async () => { const q = await req(c1.id); return !["transcript", "token", "summary", "esc", "callback", "family", "call"].some(k => k in q); }],
  ["the agency has its own login: it cannot open hospital data, and hospital staff cannot act as the agency", async () => { const a = await get("/api/supervisor/state", "desk"), b = await get("/api/doctor/appointments", "desk"), c = await post("/api/ambulance/accept", { id: c1.id }, "asha"), d = await get("/api/ambulance/state"), e = await get("/ambulance.html"), f = await post("/api/ambulance/login", { name: "x", password: "pw" });
    return a.status === 401 && b.status === 401 && c.status === 401 && d.status === 401 && e.status === 302 && f.status === 401; }],
  ["the agency accepts: the caller hears it in Kannada, with a time; staff see the ambulance", async () => { const r = await post("/api/ambulance/accept", { id: c1.id }, "desk"), t = await heard(c1.sid), e = await escOf(c1.id);
    return r.ok && /\[kn-IN\] An ambulance is on the way to you/.test(t) && /about \d+ minutes/.test(t) && e.ambulance.state === "coming" && e.ambulance.pos && /Ambulance 1 is on the way/.test(e.ambulance.label); }],
  ["staff press Resolved while the ambulance is coming: the location keeps going to the ambulance, and stops when it is finished", async () => { await post("/api/supervisor/resolve", { id: c1.id }, "asha"); const { id, t } = c1.r.share, L = { id, t, lat: 13.132, lng: 77.57, acc: 12 };
    const a = await post("/api/location", L), q = await req(id); await post("/api/ambulance/arrived", { id }, "desk"); await post("/api/ambulance/done", { id }, "desk"); const b = await post("/api/location", L), z = await req(id);
    return a.ok && !a.stop && q.loc.lat === 13.132 && b.stop === true && z.state === "done" && !z.loc && !z.phone; }],
  ["the agency cannot send one: the caller is told to call 112, staff are warned and can ask again", async () => { c2 = await start(on, "9822222222", "emergency"); c2.id = c2.r.share.id; await post("/api/ambulance/decline", { id: c2.id }, "desk"); const t = await heard(c2.sid), e = await escOf(c2.id), r = await post("/api/supervisor/ambulance/request", { id: c2.id }, "asha");
    return /could not send an ambulance/.test(t) && /112/.test(t) && e.ambulance.warn && r.ok && (await req(c2.id)).state === "requested"; }],
  ["no location: after 'where are you', the caller's next words reach the agency as the place", async () => { const c = await start(on, "9833333333", "he is not breathing", "hello", "hello"), id = c.r.share.id; const before = (await req(id)).landmark;
    return !!before && !(await req(id)).loc; }],
  ["staff can cancel; without staff login nobody can", async () => { const no = await post("/api/supervisor/ambulance/cancel", { id: c2.id }), yes = await post("/api/supervisor/ambulance/cancel", { id: c2.id }, "asha"); return no.status === 401 && yes.ok && (await req(c2.id)).state === "cancelled"; }],
  ["a call that only needs a person sends no ambulance, but staff can send one", async () => { await start(on, "9844444444", "I want to talk to a person"); const e = (await get("/api/supervisor/state", "asha")).escalations[0], none = await req(e.id), r = await post("/api/supervisor/ambulance/request", { id: e.id }, "asha");
    return e.urgency === "MEDIUM" && !none && e.ambulance.state === "none" && r.ok && (await req(e.id)).state === "requested"; }],
  ["the call has ended: the ambulance news goes by one SMS", async () => { const c = await start(on, "9855555555", "she is unconscious"), id = c.r.share.id; await post("/api/end", { sid: c.sid }); log = ""; await post("/api/ambulance/accept", { id }, "desk"); for (let i = 0; i < 20 && !/ambulance is on the way/.test(log); i++) await wait(100);
    return (log.match(/\[SMS to \+919855555555\]/g) || []).length === 1; }],
  ["an emergency in the middle of a booking: staff read the emergency first, not the old health problem", async () => { const c = await start(on, "9866666666", "new patient", "no", "book an appointment", "knee pain", "my father cannot breathe"), e = await escOf(c.r.share.id);
    return /^Trouble breathing/.test(e.card.problem) && /was calling about: knee pain/i.test(e.card.problem); }],
  ["switched off: everything works as before, with no ambulance anywhere", async () => { await off.post("/api/login", { name: "Asha", password: "pw" }, "asha"); const c = await start(off, "9811111111", "my father cannot breathe"), d = await off.get("/api/supervisor/state", "asha"), s = await off.get("/api/ambulance/state"), r = await off.post("/api/supervisor/ambulance/request", { id: d.escalations[0].id }, "asha");
    return c.r.share && !c.r.share.amb && d.ambulance === false && d.escalations[0].ambulance === null && !d.escalations[0].amb && s.status === 503 && r.status === 404; }],
];
let ok = 0; const bad = [];
for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { bad.push("ERROR in " + name + ": " + e.message); } if (r) ok++; else bad.push("FAIL: " + name); }
bad.forEach(x => console.log(x)); console.log(`Ambulance agency: ${ok}/${T.length}`);
on.p.kill(); off.p.kill(); fake.close(); for (const d of dirs) try { rmSync(d, { recursive: true, force: true }); } catch {}
process.exit(ok === T.length ? 0 : 1);
