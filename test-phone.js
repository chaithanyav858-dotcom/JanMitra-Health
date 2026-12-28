// Run: npm.cmd test -> real phone call checks (Stage 6). Twilio, the voice and the conversation are fakes: no call is made, nothing is paid.
import { readFileSync } from "node:fs";
import * as P from "./phone.js";

const env = { TWILIO_SID: "AC0001", TWILIO_TOKEN: "tok", TWILIO_FROM: "+15005550006", PUBLIC_URL: "https://jm.example.app/" };
function rig(o = {}) {
  const sessions = {}, said = [], fetched = [], finished = [], accepted = [], voiced = [];
  let n = 0;
  const contacts = o.contacts ?? [{ name: "Asha", phone: "+919800000001" }, { name: "Ravi & Co", phone: "+919800000002" }];
  const d = {
    env: o.env || env, sessions: () => sessions, session: sid => sessions[sid], contacts: () => contacts,
    fetch: async (url, opt = {}) => { fetched.push({ url, method: opt.method || "GET", auth: opt.headers?.Authorization, body: String(opt.body || "") });
      if (/\.wav$/.test(url)) return { ok: true, status: 200, arrayBuffer: async () => Buffer.from("RIFFfakewav") };
      if (/Calls\.json$/.test(url)) return { ok: true, status: 201, json: async () => ({ sid: "CA9" }) };
      return { ok: true, status: 204, json: async () => ({}) }; },
    newCall: (phone, callSid, dir) => (sessions["s" + ++n] = { id: "s" + n, channel: "phone", phone, callSid, dir, state: "ACTIVE" }),
    start: s => ({ clips: [{ lang: "en-IN", text: "Welcome. Press 1 for emergency. Press 2 for normal conversation.", lazy: true }] }),
    converse: async (s, body) => { said.push(body); return o.converse ? o.converse(s, body) : { text: "Okay.", lang: "en-IN" }; },
    say: async (s, en) => ({ clips: [{ text: en, lang: "en-IN" }] }),
    voice: c => { voiced.push(c.text); return Promise.resolve("QUFB"); },
    summary: () => "Patient Ramesh. Problem: chest pain & sweating.",
    accept: (s, name) => { accepted.push(name); if (s.handoff.acceptedAt) return { ok: false, reason: "already accepted by " + s.handoff.acceptedBy, by: s.handoff.acceptedBy }; s.handoff.acceptedAt = "now"; s.handoff.acceptedBy = name; return { ok: true }; },
    finish: s => finished.push(s.id), log: () => {},
  };
  return { ph: P.createPhone(d), sessions, said, fetched, finished, accepted, voiced };
}
const escalate = s => { s.state = "ESCALATED"; s.handoff = { id: "h1" }; };

const T = [
  ["signature matches the official Twilio library (reference value made with twilio-node 6.4.1)", () =>
    P.signature("test-token-123", "https://example.ngrok.app/twilio/key?sid=abc", { CallSid: "CA123", From: "+919876543210", To: "+15005550006", Digits: "1" }) === "smDCYM4LvsAtBDY4EkEQKocAI+I="],
  ["signature check: accepts with or without :443, refuses a changed parameter, wrong token or no header", () => {
    const p = { CallSid: "CA1", From: "+919876543210" }, u = "https://jm.example.app/twilio/voice", good = P.signature("tok", u + "", p), port = P.signature("tok", "https://jm.example.app:443/twilio/voice", p);
    return P.validSignature("tok", good, u, p) && P.validSignature("tok", port, u, p) && !P.validSignature("tok", good, u, { ...p, From: "+910000000000" })
      && !P.validSignature("other", good, u, p) && !P.validSignature("tok", "", u, p) && !P.validSignature("", good, u, p); }],
  ["not configured without all Twilio settings and PUBLIC_URL; 'Call me' then refuses and calls nobody", async () => {
    const r = rig({ env: { TWILIO_SID: "AC1" } }), x = await r.ph.callMe("+919876543210");
    return !P.configured({ TWILIO_SID: "AC1", TWILIO_TOKEN: "t", TWILIO_FROM: "+1" }) && P.configured(env) && !x.ok && /not set up/.test(x.error) && r.fetched.length === 0; }],
  ["an incoming call uses the real caller number and plays the menu through short-lived links, then records", async () => {
    const r = rig(), x = await r.ph.voice({ CallSid: "CA1", From: "+919876543210", To: "+15005550006", Direction: "inbound" }), s = r.sessions.s1;
    const play = x.match(/<Play>https:\/\/jm\.example\.app\/twilio\/audio\/([0-9a-f]{32})\.wav<\/Play>/);
    return s.phone === "+919876543210" && /<Gather input="dtmf" numDigits="1"[^>]*action="https:\/\/jm\.example\.app\/twilio\/key\?sid=s1"/.test(x) && play
      && /<\/Gather><Record action="https:\/\/jm\.example\.app\/twilio\/heard\?sid=s1"/.test(x) && r.voiced[0].includes("Press 1") && !!r.ph.store.get(play[1]); }],
  ["'Call me' (outbound) uses the called number as the caller, and posts To, From and Url to Twilio", async () => {
    const r = rig(), c = await r.ph.callMe("+919811111111"); await r.ph.voice({ CallSid: "CA2", From: env.TWILIO_FROM, To: "+919811111111", Direction: "outbound-api" });
    const f = r.fetched[0], b = new URLSearchParams(f.body);
    return c.ok && f.method === "POST" && f.url === "https://api.twilio.com/2010-04-01/Accounts/AC0001/Calls.json" && b.get("To") === "+919811111111" && b.get("From") === env.TWILIO_FROM
      && b.get("Url") === "https://jm.example.app/twilio/voice" && f.auth === "Basic " + Buffer.from("AC0001:tok").toString("base64") && r.sessions.s1.phone === "+919811111111"; }],
  ["keys 1, 2, 0 and # reach the shared conversation as they are; no key is silence", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+919876543210", Direction: "inbound" });
    for (const k of ["1", "2", "0", "#", ""]) await r.ph.key({ sid: "s1" }, { Digits: k });
    return JSON.stringify(r.said) === JSON.stringify([{ text: "1" }, { text: "2" }, { text: "0" }, { text: "#" }, { silent: true }]); }],
  ["a spoken answer: the recording is downloaded (WAV, with auth), transcribed by the same conversation, then deleted", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+919876543210", Direction: "inbound" });
    const url = "https://api.twilio.com/2010-04-01/Accounts/AC0001/Recordings/RE0123abcd";
    const x = await r.ph.heard({ sid: "s1" }, { RecordingUrl: url, RecordingDuration: "4" }); await new Promise(z => setTimeout(z, 10));
    const get = r.fetched.find(f => f.method === "GET"), del = r.fetched.find(f => f.method === "DELETE");
    return get.url === url + ".wav" && /^Basic /.test(get.auth) && r.said[0].mime === "audio/wav" && Buffer.from(r.said[0].audio, "base64").toString() === "RIFFfakewav"
      && del.url === url + ".json" && /<Play>/.test(x) && /<Record /.test(x); }],
  ["a key that ended the recording counts as the key (# = emergency); the recording is still deleted", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" });
    await r.ph.heard({ sid: "s1" }, { RecordingUrl: "https://api.twilio.com/x/Recordings/RE77", RecordingDuration: "2", Digits: "#" }); await new Promise(z => setTimeout(z, 10));
    return r.said[0].text === "#" && !r.fetched.some(f => f.method === "GET") && r.fetched.some(f => f.method === "DELETE" && /RE77\.json$/.test(f.url)); }],
  ["silence (no recording, an empty one, or the fallback redirect) goes to the existing silence handling", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" });
    await r.ph.heard({ sid: "s1" }, {}); await r.ph.heard({ sid: "s1" }, { RecordingUrl: "https://api.twilio.com/x/Recordings/RE1", RecordingDuration: "0" }); await r.ph.heard({ sid: "s1", silent: "1" }, {});
    return r.said.length === 3 && r.said.every(b => b.silent); }],
  ["audio links expire after 10 minutes; unknown links give nothing", () => {
    let t = 0; const st = P.audioStore(() => t), id = st.put("QUFB"); const ok = !!st.get(id); t = P.AUDIO_MS + 1;
    return ok && st.get(id) === null && st.get("nope") === null && /^[0-9a-f]{32}$/.test(id); }],
  ["unknown call, or a browser session, cannot be driven from the phone routes", async () => {
    const r = rig(); r.sessions.w = { id: "w", channel: "web" };
    return [await r.ph.key({ sid: "zz" }, { Digits: "1" }), await r.ph.heard({ sid: "w" }, {})].every(x => /<Hangup\/>/.test(x)) && r.said.length === 0; }],
  ["escalation: after the emergency reply, staff are dialled in order; each must press 1 after hearing a summary", async () => {
    const r = rig({ converse: s => { escalate(s); return { text: "I have alerted our hospital staff. Where are you?" }; } });
    await r.ph.voice({ CallSid: "CA1", From: "+919876543210", Direction: "inbound" });
    const a = await r.ph.key({ sid: "s1" }, { Digits: "1" });                     // emergency reply + "where are you": no dial yet
    const b = await r.ph.heard({ sid: "s1" }, {});                                // next turn: dial contact 1
    const sc = r.ph.screen({ sid: "s1", i: "0" });
    return !/<Dial/.test(a) && /<Record /.test(a) && /<Dial action="https:\/\/jm\.example\.app\/twilio\/dialed\?sid=s1&amp;i=0"[^>]*><Number url="https:\/\/jm\.example\.app\/twilio\/screen\?sid=s1&amp;i=0"[^>]*>\+919800000001<\/Number><\/Dial>/.test(b)
      && r.voiced.some(v => v === P.CONNECTING) && /<Gather input="dtmf" numDigits="1"[^>]*screened\?sid=s1&amp;i=0[^>]*><Say>[^<]*chest pain &amp; sweating[^<]*Press 1/.test(sc) && /<\/Gather><Say>Not connected\. Goodbye\.<\/Say><Hangup\/>$/.test(sc.replace("</Response>", "")); }],
  ["staff who do not press 1 are not connected; the next contact is dialled; pressing 1 accepts and connects", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" }); const s = r.sessions.s1; escalate(s); s.escSeen = true; s.dial = { i: 0, accepted: false };
    const no = r.ph.screened({ sid: "s1", i: "0" }, { Digits: "2" }), next = await r.ph.dialed({ sid: "s1", i: "0" }, { DialCallStatus: "completed" });
    const yes = r.ph.screened({ sid: "s1", i: "1" }, { Digits: "1" }), end = await r.ph.dialed({ sid: "s1", i: "1" }, { DialCallStatus: "completed" });
    return /<Hangup\/>/.test(no) && /screen\?sid=s1&amp;i=1[^>]*>\+919800000002</.test(next) && !/<Hangup/.test(yes) && /Connecting you/.test(yes)
      && JSON.stringify(r.accepted) === '["Ravi & Co"]' && s.handoff.acceptedBy === "Ravi & Co" && /<Hangup\/>/.test(end) && r.finished.includes("s1"); }],
  ["a second staff member cannot take a call someone else accepted", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" }); const s = r.sessions.s1; escalate(s); s.dial = { i: 0, accepted: false }; s.handoff.acceptedAt = "x"; s.handoff.acceptedBy = "Asha";
    const x = r.ph.screened({ sid: "s1", i: "1" }, { Digits: "1" }); return /Already taken: already accepted by Asha/.test(x) && /<Hangup\/>/.test(x) && !s.dial.accepted; }],
  ["if nobody accepts, the call returns to the caller with an honest message and keeps listening", async () => {
    const r = rig(); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" }); const s = r.sessions.s1; escalate(s); s.escSeen = true; s.dial = { i: 1, accepted: false };
    const x = await r.ph.dialed({ sid: "s1", i: "1" }, { DialCallStatus: "no-answer" });
    return s.dial.done && r.voiced.includes(P.NO_STAFF) && !/<Dial/.test(x) && /<Record /.test(x) && !r.finished.length; }],
  ["no staff contacts: no dialling, the caller keeps talking to the AI (staff see it on the supervisor page)", async () => {
    const r = rig({ contacts: [], converse: s => { escalate(s); return { text: "Alerted." }; } }); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" });
    const a = await r.ph.key({ sid: "s1" }, { Digits: "1" }), b = await r.ph.heard({ sid: "s1" }, {}); return ![a, b].some(x => /<Dial/.test(x)); }],
  ["the call ends: goodbye is played then hang up; a hang-up during recording ends the call too", async () => {
    const r = rig({ converse: s => { s.done = true; return { text: "Goodbye." }; } }); await r.ph.voice({ CallSid: "CA1", From: "+91", Direction: "inbound" });
    const x = await r.ph.key({ sid: "s1" }, { Digits: "2" }); const r2 = rig(); await r2.ph.voice({ CallSid: "CA2", From: "+91", Direction: "inbound" });
    const y = await r2.ph.heard({ sid: "s1" }, { Digits: "hangup" });
    return /<Play>[^<]+<\/Play><Hangup\/>/.test(x) && r.finished.includes("s1") && /<Hangup\/>/.test(y) && r2.finished.includes("s1") && r2.said.length === 0; }],
  ["the browser and the phone share one conversation function (server.js)", () => {
    const src = readFileSync(new URL("./server.js", import.meta.url), "utf8");
    return /async function converse\(s, body\)/.test(src) && /await converse\(s, req\.body\)/.test(src) && /createPhone\(\{[\s\S]{0,200}converse,/.test(src); }],
];
let ok = 0;
for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { console.log("   error:", e.message); } if (r) ok++; console.log(r ? "PASS" : "FAIL", name); }
console.log(`\nPhone calls: ${ok}/${T.length}`); process.exit(ok === T.length ? 0 : 1);
