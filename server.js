import "dotenv/config";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");   // avoids connect timeouts on networks with broken IPv6
import express from "express";
import { randomBytes, createHash, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import cron from "node-cron";
import * as flow from "./flow.js";
import * as db from "./db.js";
import * as llm from "./llm.js";
import * as esc from "./escalation.js";
import * as phoneLib from "./phone.js";
import * as RB from "./rebook.js";
import * as PAY from "./pay.js";
import * as AT from "./attend.js";
import * as AMB from "./ambulance.js";
import * as tri from "./triage.js";
import * as FG from "./forget.js";
import { timesKept, longTimes } from "./say-check.js";
import { check as safetyCheck } from "./safety.js";
import { maskPhone, hideWords, hideQuotes, hideNumbers, maskDeep, staffView } from "./privacy.js";
import { upcoming_appointments, all_bookings, dkey, get_appointment, FEE, get_family, set_family, booking_stats } from "./hospital.js";
 
const KEY = process.env.SARVAM_API_KEY, API = process.env.SARVAM_API_URL || "https://api.sarvam.ai";   // URL override only for tests (a fake Sarvam)
const app = express();
process.on("unhandledRejection", e => console.error("BACKGROUND ERROR (the server keeps running):", e?.message || e));   // one failed request must never end everyone's call
const wrap = f => (q, r) => f(q, r).catch(e => { console.error("ERROR:", e.message, e.cause?.code || e.cause?.message || ""); r.status(500).json({ error: e.message }); });
app.use(express.json({ limit: "15mb" }));
// ---------- Staff login (STAFF_PASSWORD in .env). Without it, staff pages and their APIs are refused. ----------
const staffSessions = new Map(), loginTries = new Map();
const cookies = req => Object.fromEntries((req.headers.cookie || "").split(/;\s*/).filter(x => x.includes("=")).map(x => { const i = x.indexOf("="); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
const staffOf = req => { const v = staffSessions.get(cookies(req).jm_staff || ""); return v && v.exp > Date.now() ? v.name : null; };
const ambSessions = new Map(), ambOf = req => { const v = ambSessions.get(cookies(req).jm_amb || ""); return v && v.exp > Date.now() ? v.name : null; };   // the ambulance agency has its own login: it never opens hospital pages
const sameText = (a, b) => { const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest(); return timingSafeEqual(x, y); };
const STAFF_PAGES = /^\/(supervisor|doctor|impact|rebook|evaluate)\.html$/;
app.use((req, res, next) => {                      // staff pages: log in first
  if (!STAFF_PAGES.test(req.path)) return next();
  if (!process.env.STAFF_PASSWORD) return res.status(503).send("Staff pages are locked: set STAFF_PASSWORD in .env and restart the server.");
  if (!staffOf(req)) return res.redirect("/login.html?next=" + encodeURIComponent(req.path));
  next();
});
app.use((req, res, next) => {                      // the ambulance agency's screen
  if (req.path !== "/ambulance.html") return next();
  if (!AMB.enabled() || !process.env.AMBULANCE_PASSWORD) return res.status(503).send("The ambulance page is off: set AMBULANCE_DEMO=1 and AMBULANCE_PASSWORD in .env and restart the server.");
  if (!ambOf(req)) return res.redirect("/login.html?next=/ambulance.html");
  next();
});
// HIDE_LATER=1 in .env: the app shows only the core call, emergency and takeover features. Nothing is deleted: empty the setting to bring the rest back.
const HIDE_LATER = process.env.HIDE_LATER === "1";
if (HIDE_LATER) Object.assign(process.env, { PAYMENT_DEMO: "", UPI_ID: "", ATTENDANCE_CHECK: "off" });
app.get("/later.css", (_, res) => res.type("text/css").set("Cache-Control", "no-store").send(HIDE_LATER ? ".later{display:none!important}" : ""));
app.use(express.static("public"));
const needStaff = (req, res, next) => {
  if (!process.env.STAFF_PASSWORD) return res.status(503).json({ error: "Staff login is not set up: add STAFF_PASSWORD to .env" });
  const n = staffOf(req); if (!n) return res.status(401).json({ error: "Please log in" }); req.staff = n; next();
};
app.use(["/api/supervisor", "/api/doctor", "/api/stats", "/api/test-reminders", "/api/test-sms", "/api/staff"], needStaff);
app.use("/api/ambulance", (req, res, next) => {
  if (!AMB.enabled() || !process.env.AMBULANCE_PASSWORD) return res.status(503).json({ ok: false, error: "The ambulance page is off." });
  if (req.path === "/login") return next();
  const n = ambOf(req); if (!n) return res.status(401).json({ error: "Please log in" }); req.agent = n; next();
});
const login = (setting, cookie, store, event) => (req, res) => {
  const ip = req.ip, now = Date.now(), tries = (loginTries.get(ip) || []).filter(x => now - x < 60000);
  if (tries.length >= 5) return res.status(429).json({ ok: false, error: "Too many tries. Wait a minute." });
  if (!process.env[setting]) return res.status(503).json({ ok: false, error: `Login is not set up: add ${setting} to .env` });
  const name = String(req.body.name || "").trim().slice(0, 40);
  if (!name || !sameText(req.body.password || "", process.env[setting])) { loginTries.set(ip, [...tries, now]); return res.status(401).json({ ok: false, error: "Wrong name or password." }); }
  const tok = randomBytes(24).toString("hex"); store.set(tok, { name, exp: now + 12 * 36e5 });
  const secure = (req.headers["x-forwarded-proto"] || req.protocol) === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${cookie}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}`); flow.logGlobal(event, { name });
  res.json({ ok: true, name });
};
app.post("/api/login", login("STAFF_PASSWORD", "jm_staff", staffSessions, "staff_login"));
app.post("/api/ambulance/login", login("AMBULANCE_PASSWORD", "jm_amb", ambSessions, "ambulance_login"));
app.post("/api/logout", (req, res) => { staffSessions.delete(cookies(req).jm_staff || ""); res.setHeader("Set-Cookie", "jm_staff=; Path=/; Max-Age=0"); res.json({ ok: true }); });
app.get("/api/me", (req, res) => res.json({ name: staffOf(req) }));
app.get("/api/ambulance/me", (req, res) => res.json({ name: req.agent }));
 
// ---------- Sarvam ----------
const H = { "api-subscription-key": KEY, "Content-Type": "application/json" };
async function check(r) { if (!r.ok) throw new Error("Sarvam " + r.status + ": " + (await r.text())); }
// No credits (402): no retry can help, so say it once in the terminal and stop asking for a minute. The call goes on without waiting:
// saved prompts still play, other sentences use the browser's own voice, and emergencies (# key, typed words) still work.
let brokeUntil = 0; const broke = () => Date.now() < brokeUntil;
async function sfetch(url, opts, tries = 3, ms = 20000) {   // retry network blips
  if (broke()) throw new Error("Sarvam credits are finished");
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
      if (r.status === 402) { if (!broke()) console.error("\n*** SARVAM CREDITS ARE FINISHED (402). Add credits at dashboard.sarvam.ai. Until then the AI uses the browser's basic voice and cannot understand speech. ***\n"); brokeUntil = Date.now() + 60000; }
      return r;
    } catch (e) { if (i >= tries - 1) throw e; console.warn("Sarvam retry:", e.cause?.code || e.message); await new Promise(r => setTimeout(r, 400)); }
  }
}
const normPhone = p => { const d = String(p || "").replace(/\D/g, ""); return d.length === 10 ? "+91" + d : "+" + d; };
// Fixed prompts (menu, greeting, common questions) are translated and voiced once, then kept on disk in cache/,
// so even the first call after a restart answers them instantly. Only fixed sentences are stored: never a caller's name or details.
const CACHE = process.env.CACHE_DIR || "cache";   // CACHE_DIR: tests use a throwaway folder
 try { mkdirSync(CACHE, { recursive: true }); } catch {}
const SAVED = process.env.CACHE_DIR ? [CACHE] : [CACHE, "voices"];   // voices/ is in git, so a new server (Render) starts with the clips and does not pay for them again
const cname = (lang, en) => `${createHash("sha1").update(lang + "|" + en).digest("hex").slice(0, 20)}.json`;
const warmed = new Set();
async function warmOne(en, lang, already) {      // already = the text is in that language already (no translation)
  const f = cname(lang, en);
  for (const d of SAVED) try { const c = JSON.parse(readFileSync(`${d}/${f}`, "utf8")); if (!already) tcache.set(lang + "|" + en, c.t); acache.set(lang + "|" + c.t, c.a); return; } catch {}
  const t = already ? en : await translate(en, lang), a = await tts(t, lang);
  if (a) try { writeFileSync(`${CACHE}/${f}`, JSON.stringify({ en, t, a })); } catch {}
}
let live = 0;                                    // replies being made right now: warming waits for them
const calm = async () => { while (live) await new Promise(r => setTimeout(r, 150)); };
async function warm(lang) {                       // pre-load a language's fixed prompts (one at a time, and never while a caller is waiting)
  if (warmed.has(lang)) return; warmed.add(lang);
  const fixed = [...flow.WARM, ...sentences(flow.greetText(HELLO[lang]))];
  if (lang === "en-IN") fixed.push(MENU[0][1], MENU_AGAIN, ASK_LANG, ASK_LANG_AGAIN);   // spoken as whole clips before the language is known
  for (const e of fixed) { await calm(); try { await warmOne(e, lang); } catch { if (broke()) { warmed.delete(lang); return; } } }
  for (const [l, text] of SOS) if (l === lang) try { await warmOne(text, l, true); } catch {}   // the emergency message, already written in this language
}
const tcache = new Map(), acache = new Map();   // repeat prompts are free
async function translate(text, to, from = "en-IN") {
  if (to === from) return text;
  const ck = to + "|" + text; if (tcache.has(ck)) return tcache.get(ck);
  const ask = async input => { const r = await sfetch(`${API}/translate`, { method: "POST", headers: H,
    body: JSON.stringify({ input, source_language_code: from, target_language_code: to, model: "mayura:v1" }) }, 2, 8000); await check(r); return (await r.json()).translated_text || text; };
  let out = await ask(text);
  if (from === "en-IN" && !timesKept(text, out)) {   // the translation changed a clock time: try the times written another way, else keep the English sentence
    out = await ask(longTimes(text)); const ok = timesKept(text, out); console.log(`Translation (${to}) changed a time: ${ok ? "second wording used" : "kept in English"}: ${hideWords(text)}`); if (!ok) out = text;
  }
  if (to === "kn-IN") out = out.replace(/^ಶರಿ(?=[\s,.])/, "ಸರಿ");   // the translator misspells "Okay" at the start of a sentence
  tcache.set(ck, out); return out;
}
const inflight = new Map();                       // a voice clip already being made: later requests for it wait for that one instead of asking again
function tts(text, lang) {
  const ak = lang + "|" + text; if (acache.has(ak)) return Promise.resolve(acache.get(ak));
  if (!inflight.has(ak)) inflight.set(ak, ttsFetch(text, lang, ak).finally(() => inflight.delete(ak)));
  return inflight.get(ak);
}
async function ttsFetch(text, lang, ak) {          // returns base64 wav, or undefined (the page then uses the browser's voice)
  for (let i = 0; i < 3; i++) {
    let r; try { r = await sfetch(`${API}/text-to-speech`, { method: "POST", headers: H,
      body: JSON.stringify({ text: text.slice(0, 480), target_language_code: lang, model: "bulbul:v3", speaker: "shubh" }) }, 2, 10000); } catch (e) { if (!broke()) console.error("TTS failed", e.message); return undefined; }
    if (r.status === 429 || r.status === 503) { if (i < 2) await new Promise(x => setTimeout(x, 400 * (i + 1))); continue; }   // short waits: a long silence is worse than the basic voice
    if (r.status === 402) return undefined;
    if (!r.ok) { console.error("TTS failed", r.status, await r.text()); return undefined; }
    const a = (await r.json()).audios?.[0]; if (a) acache.set(ak, a); return a;
  }
  console.error("TTS gave up: Sarvam is busy or the per-minute limit is reached (429/503)");
}
const sttToEnglish = (b64, mime) => stt(b64, mime).then(x => x.text);
async function stt(b64, mime) {             // speech in any Indian language -> { English text, detected language }
  const fd = new FormData();
  const type = (mime || "audio/webm").split(";")[0]; fd.append("file", new Blob([Buffer.from(b64, "base64")], { type }), /wav/.test(type) ? "a.wav" : "a.webm");   // phone recordings are WAV
  fd.append("model", "saaras:v2.5");
  const r = await sfetch(`${API}/speech-to-text-translate`, { method: "POST", headers: { "api-subscription-key": KEY }, body: fd });
  await check(r); const j = await r.json(); console.log("heard:", hideWords(j.transcript), j.language_code || ""); return { text: j.transcript || "", lang: j.language_code };
}
 
// ---------- SMS ----------
// ---------- Staff alerts: an ordered ladder until one person accepts (escalation.js). Runs every 2 s and after a restart. ----------
async function sendStaff(c, h, key, round) {
  const link = `${baseOf(h)}/accept.html?id=${h.id}&k=${key}`;
  const st = await sendSMS(normPhone(c.phone), esc.smsText(h, c, reachable(link) ? link : "on the supervisor page") + (h.urgency === "HIGH" ? liveLoc(h) : "") + (round > 1 ? ` (reminder ${round})` : ""), null, true);
  flow.logGlobal("staff_alerted", { handoff: h.id, to: c.name, round, status: st }); return st;
}
let warnedNoStaff = false;
async function escalateNow(h) {
  const list = esc.contacts();
  if (!list.length) { if (!warnedNoStaff) console.log("STAFF_CONTACTS / STAFF_PHONE not set: staff will only see emergencies on the supervisor page (this is shown once)."); warnedNoStaff = true; return; }
  if ((await esc.tick(h, list, sendStaff)).length) db.saveEscalation(h);
}
const ESC_MAX_AGE_MS = (+process.env.ESC_MAX_AGE_MINUTES || 30) * 60000;   // older open emergencies (e.g. from earlier test calls) stop sending reminders; they stay on the supervisor page
let ticking = false;
setInterval(async () => { if (ticking) return; ticking = true; try { for (const h of handoffs) if (esc.isOpen(h) && Date.now() - Date.parse(h.ts) < ESC_MAX_AGE_MS) await escalateNow(h); } finally { ticking = false; } }, 2000);
// Live location: each emergency gets a secret tracking link. Set PUBLIC_URL in .env (e.g. your ngrok https address) so the link opens on staff phones.
const baseOf = (h, s) => (process.env.PUBLIC_URL || s?.base || h?.base || "http://localhost:" + (process.env.PORT || 3000)).replace(/\/$/, "");
const reachable = u => !/^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);   // a localhost link cannot open on anyone else's phone: leave it out of SMS
const liveLoc = (h, s, label = " Live location: ") => { const u = trackLink(h, s); return reachable(u) ? label + u : ""; };
const trackLink = (h, s) => `${(process.env.PUBLIC_URL || s?.base || h?.base || "http://localhost:" + (process.env.PORT || 3000)).replace(/\/$/, "")}/track.html?id=${h.id}&t=${h.token}`;
const SHARE_MS = 30 * 60000;
const TRACK_MS = (+process.env.TRACK_LINK_HOURS || 6) * 36e5;   // the staff tracking link stops working after this (and 30 minutes after "Resolved")                     // location sharing stops 30 minutes after the emergency, or when staff mark it handled
async function sendLandmark(s) {                 // the caller told us where they are: pass it to staff at once
  const h = s.handoff; if (!h || !s.landmark || h.landmark === s.landmark) return;
  h.landmark = s.landmark; db.saveEscalation(h);
  const to = (process.env.STAFF_PHONE || "").split(",").map(x => x.trim()).filter(Boolean);
  for (const t of to) await sendSMS(normPhone(t), `JanMitra Health: ${h.name} says they are at: "${String(s.landmark).slice(0, 120)}".${liveLoc(h, s)}`, null, true);
  if (h.family) await sendSMS(s.family, await familyText(s, `JanMitra Health: ${who(s)} says they are at: "${String(s.landmark).slice(0, 120)}".`, trackLink(h, s)), null, true);
}
// Family alert: in an emergency, the family member on file gets an SMS, in the caller's language, with the live-location link.
// Elderly people often live alone: the family hears at once, not hours later.
const who = s => s.p.name || "Someone";
async function familyText(s, prose, link) {        // translate only the sentences: links and phone numbers must reach the family exactly as they are
  const [a, b, c] = await Promise.all([prose, "Live location:", "Their number:"].map(x => smsText(x, s.lang || "en-IN")));
  return reachable(link) ? `${a} ${b} ${link} ${c} ${s.phone}` : `${a} ${c} ${s.phone}`;
}
async function notifyFamily(h, s) {
  if (!s.family || s.family === s.phone || isStaffPhone(normPhone(s.family))) return;
  const what = /^(Caller|No clear|Could not)/.test(h.reason) ? "" : ` (${String(h.reason).split(/[:(]/)[0].trim().slice(0, 60)})`;   // a symptom is worth saying; "pressed 1" is not
  const msg = `JanMitra Health: ${who(s)} called the hospital with an emergency${what}. Hospital staff have been alerted and are responding.`;
  const st = await sendSMS(s.family, await familyText(s, msg, trackLink(h, s)), null, true);
  h.family = "…" + s.family.slice(-4) + (st === "failed" ? " (SMS failed)" : ""); db.saveEscalation(h);
  flow.logGlobal("family_alerted", { handoff: h.id, to: "…" + s.family.slice(-4), status: st });
}
const smsText = (t, lang) => process.env.SMS_ENGLISH_ONLY === "1" ? Promise.resolve(t) : translate(t, lang).catch(() => t);   // SMS in the caller's language (set SMS_ENGLISH_ONLY=1 if your gateway garbles regional text)
let smsPausedUntil = 0;
function pauseSMS(retryAfter) {                  // Retry-After is seconds or a date; without one, wait 15 minutes
  const s = +retryAfter, d = Date.parse(retryAfter || ""), until = s > 0 ? Date.now() + s * 1000 : d > Date.now() ? d : Date.now() + 15 * 60000;
  smsPausedUntil = Math.min(until, Date.now() + 60 * 60000); console.log(`SMS rate limit reached: paused until ${new Date(smsPausedUntil).toLocaleTimeString()}`);
}
// Monthly SMS limit (httpSMS free plan: 200). The last SMS_RESERVE messages are kept for emergencies: summaries and reminders stop first.
const smsLeft = p => { const max = +process.env.SMS_MONTHLY_LIMIT || (p === "httpsms" ? 200 : Infinity); return max === Infinity ? max : Math.max(0, max - db.sentSince(p, new Date(Date.now() - 30 * 864e5).toISOString())); };
const SMS_RESERVE = () => process.env.SMS_RESERVE ? +process.env.SMS_RESERVE : 30;
const isStaffPhone = p => esc.contacts().some(c => normPhone(c.phone) === p);   // staff already get every emergency alert: no second SMS as "family" to the same phone
async function sendSMS(to, body, logBody, urgent) {
  if (!to) return "failed";                        // the number was deleted ("delete my data")
  // SMS_PROVIDER: console | httpsms | twilio | whatsapp | android | fast2sms. Every attempt is saved in the database (messages table).
  const p = process.env.SMS_PROVIDER || "console"; let status = "sent", detail = "";
  if (!urgent && smsLeft(p) <= SMS_RESERVE()) {
    console.log(`SMS NOT SENT to ${maskPhone(to)}: only ${smsLeft(p)} left this month, kept for emergencies`);
    try { db.logMessage({ provider: p, to, body: logBody || body, status: "failed", detail: "monthly limit: the rest is kept for emergencies" }); } catch {} return "failed";
  }
  if (p !== "console" && smsPausedUntil > Date.now()) {   // the gateway said "too many": do not hammer it, just record the miss
    console.log(`${p}: SMS NOT SENT to ${maskPhone(to)} (paused until ${new Date(smsPausedUntil).toLocaleTimeString()} after a rate limit)`);
    try { db.logMessage({ provider: p, to, body: logBody || body, status: "failed", detail: "rate limited: paused" }); } catch {} return "failed";
  }
  try {
    if (p === "twilio" || p === "whatsapp") {
      const { TWILIO_SID: sid, TWILIO_TOKEN: tok, TWILIO_FROM: from } = process.env, wa = p === "whatsapp" ? "whatsapp:" : "";
      const r = await sfetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: "POST",
        headers: { Authorization: "Basic " + Buffer.from(`${sid}:${tok}`).toString("base64") }, body: new URLSearchParams({ To: wa + to, From: wa + from, Body: body }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) { status = "failed"; detail = `${r.status}: ${j.message || ""}`; }
    } else if (p === "httpsms") {            // httpSMS app (APK from github.com/NdoleStudio/httpsms) on your Android phone: a real SMS from your own SIM, sent over the internet. https://httpsms.com
      const r = await sfetch("https://api.httpsms.com/v1/messages/send", { method: "POST", headers: { "x-api-key": process.env.HTTPSMS_KEY || "", "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ content: body, from: normPhone(process.env.HTTPSMS_FROM), to }) });
      if (!r.ok) { status = "failed"; detail = `${r.status}: ${(await r.text()).slice(0, 200)}`; if (r.status === 429) pauseSMS(r.headers.get("retry-after")); }
    } else if (p === "android") {            // your own phone + SIM sends the SMS (no company or registration needed)
      const { ANDROID_SMS_URL: url, ANDROID_SMS_USER: u, ANDROID_SMS_PASS: pw } = process.env;
      const r = await sfetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + Buffer.from(`${u}:${pw}`).toString("base64") },
        body: JSON.stringify({ message: body, phoneNumbers: [to] }) });
      if (!r.ok) { status = "failed"; detail = `${r.status}: ${(await r.text()).slice(0, 200)}`; }
    } else if (p === "fast2sms") {
      const r = await sfetch("https://www.fast2sms.com/dev/bulkV2", { method: "POST", headers: { authorization: process.env.FAST2SMS_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ route: "q", message: body, language: /[^\x00-\x7F]/.test(body) ? "unicode" : "english", numbers: to.replace(/\D/g, "").slice(-10) }) });
      const j = await r.json().catch(() => ({})); if (!(r.ok && j.return)) { status = "failed"; detail = `${r.status}: ${j.message || JSON.stringify(j)}`; }
    } else { status = "printed"; console.log(`\n[SMS to ${maskPhone(to)}]\n${hideNumbers(body)}\n`); }   // SMS is off: the terminal stands in for the phone, so the text is shown
  } catch (e) { status = "failed"; detail = `${e.message} ${e.cause?.code || ""}`; }
  if (status !== "printed") console.log(status === "sent" ? `${p}: SMS sent to ${maskPhone(to)}` : `${p}: SMS FAILED to ${maskPhone(to)} -> ${hideNumbers(detail)}`);
  try { db.logMessage({ provider: p, to, body: logBody || body, status, detail }); } catch {}
  if (status === "sent" && smsLeft(p) !== Infinity) console.log(`SMS left this month: about ${smsLeft(p)}`);
  return status;
}
 
// ---------- Conversation (state machine lives in flow.js) ----------
const HELLO = { "kn-IN": "Namaskara", "hi-IN": "Namaste", "ta-IN": "Vanakkam", "te-IN": "Namaskaram", "ml-IN": "Namaskaram",
  "mr-IN": "Namaskar", "bn-IN": "Nomoshkar", "gu-IN": "Namaste", "pa-IN": "Sat Sri Akal", "en-IN": "Hello" };
const sessions = {}, handoffs = db.allEscalations(), outbound = [];
flow.reminders.push(...db.getReminders());           // reminders and the audit log survive a restart
flow.audit.push(...db.recentAudit(200)); flow.setAuditSink(db.addAudit);
FG.setup({ handoffs, audit: flow.audit, reminders: flow.reminders, forgot(phone, names) {      // copies in memory go too
  for (const x of Object.values(sessions)) if (x.phone === phone) { Object.assign(x, { transcript: [], family: null, forgot: !x.handoff || x.handoff.handled }); if (x.forgot) x.p.name = null; }
  for (const [k, v] of tcache) if (names.some(n => k.includes(n))) { tcache.delete(k); acache.delete(k.split("|")[0] + "|" + v); }
  db.setReminders(flow.reminders);
} });
const cleanOld = () => { try { const r = FG.purgeOld(); if (r.calls + r.messages + r.alerts + r.log) { db.setReminders(flow.reminders); flow.logGlobal("old_data_deleted", r); console.log(`PRIVACY: details older than ${FG.keepDays()} days deleted: ${r.calls} calls, ${r.messages} messages, ${r.alerts} alerts, ${r.log} log lines`); } } catch (e) { console.error("old data:", e.message); } };
 
// Speed: split into sentences, translate them in parallel, speak the first piece as soon as it is ready; the rest are fetched while it plays.
// Measured with bulbul:v3: a voice takes about 0.35 s + 20 ms per letter to make, and plays for about 65 ms per letter. So the first piece is
// short (heard in under a second), but never 2-3 words, and the second is at most 3 times as long: it is ready before the first one ends.
// Later sentences that need a new voice are joined (fewer requests); sentences already voiced stay separate, because they play at once.
const sentences = t => (t.replace(/Dr\./g, "Dr\u00a7").match(/[^.!?]+[.!?]*/g) || [t]).map(x => x.replace(/\u00a7/g, ".").trim()).filter(Boolean);
const FIRST_MIN = 22, PIECE_MAX = 180, voiced = c => acache.has(c.lang + "|" + c.text);
function cutComma(c, min, max, last) {            // cut at a comma between min and max letters, but not one inside a number like "9,30"
  const at = [...c.text.matchAll(/(?<!\d)[,،।](?!\d)/gu)].map(m => m.index + 1).filter(i => i >= min && i <= max && c.text.length - i >= 12), i = last ? at.at(-1) : at[0];
  return i ? [{ ...c, text: c.text.slice(0, i).trim() }, { ...c, text: c.text.slice(i).trim() }] : [c];
}
function join(list, room) {                       // neighbours that both need a new voice become one piece; room = how long the first of them may be
  const out = [];
  for (let c of list) {
    if (!out.length && !voiced(c) && c.text.length > room) { const [x, y] = cutComma(c, 20, room, true); if (y) { out.push(x, y); continue; } }
    const l = out.at(-1), max = out.length === 1 ? room : PIECE_MAX;
    if (l && !voiced(l) && !voiced(c) && l.lang === c.lang && l.text.length + c.text.length < max) l.text += " " + c.text; else out.push({ ...c });
  }
  return out;
}
async function reply(s, en) {
  live++;
  try {
    const lang = s.lang, parts = sentences(en).map(p => translate(p, lang).then(text => ({ text, lang }), e => { if (!broke()) console.error("translation failed, said in English:", e.message); return { text: p, lang: "en-IN" }; }));
    const one = await parts[0], early = voiced(one) || one.text.length >= FIRST_MIN;   // long enough: start its voice now, before the others are translated
    const [head, ...tail] = voiced(one) || one.text.length < 60 ? [{ ...one }] : cutComma(one, FIRST_MIN, 90);
    const start = early ? tts(head.text, head.lang) : null, rest = await Promise.all(parts.slice(1));
    if (!early) while (rest.length && !voiced(rest[0]) && rest[0].lang === head.lang && head.text.length < FIRST_MIN) head.text += " " + rest.shift().text;
    const pieces = [head, ...join([...tail, ...rest], Math.max(50, Math.min(PIECE_MAX, head.text.length * 3)))];
    const voices = pieces.map((c, i) => i || !start ? tts(c.text, c.lang) : start);   // all started at once, in the background
    const clips = pieces.map((c, i) => i ? { ...c, lazy: true } : { ...c, audio: null });
    clips[0].audio = await voices[0];
    return { clips, text: pieces.map(c => c.text).join(" "), done: s.done, ...(broke() ? { basicVoice: true } : {}) };
  } finally { live--; }
}
// Speech the service could not process (no credits, no network) counts as "not understood": the call goes on, and staff are alerted if it repeats.
const hear = body => stt(body.audio, body.mime).catch(e => { if (!broke()) console.error("speech-to-text failed:", e.message); return { text: "", down: true }; });
// The caller's page stopped the AI because of a sound, but no words were in it (echo, a cough, a door): the AI carries on where it was.
const onlyNoise = (body, h) => body.barge && body.audio && !h.down && !String(h.text || "").trim();
const LANGS=[["kn-IN",/kannad|ಕನ್ನಡ/i],["hi-IN",/hindi|हिन्दी|हिंदी/i],["en-IN",/english|इंग्लिश/i],["ta-IN",/tamil|தமிழ்/i],["te-IN",/telugu|తెలుగు/i],["ml-IN",/malayalam|മലയാളം/i],["mr-IN",/marathi|मराठी/i],["bn-IN",/bengali|bangla|বাংলা/i],["gu-IN",/gujarati|ગુજરાતી/i],["pa-IN",/punjabi|ਪੰਜਾਬੀ/i]];
const CODES = LANGS.map(([c]) => c);
const pickLang = t => LANGS.find(([, r]) => r.test(t))?.[0];                 // caller named a language: "Kannada", "ಕನ್ನಡ", "I want Hindi"
const SCRIPTS = [["kn-IN", /[ಀ-೿]/], ["hi-IN", /[ऀ-ॿ]/], ["ta-IN", /[஀-௿]/], ["te-IN", /[ఀ-౿]/], ["ml-IN", /[ഀ-ൿ]/],
  ["bn-IN", /[ঀ-৿]/], ["gu-IN", /[઀-૿]/], ["pa-IN", /[਀-੿]/], ["en-IN", /[a-z]/i]];
const scriptLang = t => SCRIPTS.find(([, r]) => r.test(t))?.[0];             // typed text: language from its script
const MENU = [["en-IN", "Welcome to JanMitra Health. Press 1 for emergency. Press 2 for normal conversation."]];
const MENU_AGAIN = "Sorry, I did not catch that. Press 1 for emergency. Press 2 for normal conversation.";
const ASK_LANG = "Please tell us your language, and keep talking in it.";
const ASK_LANG_AGAIN = "Sorry, I could not tell which language that was. Please say the name of your language, for example Kannada, Hindi or English.";
const SOS=[["en-IN","I have alerted our hospital staff right away. They will call you back. If a life is in danger, call 112 now. " + flow.LANDMARK_ASK],["kn-IN","ನಾವು ತಕ್ಷಣ ಆಸ್ಪತ್ರೆ ಸಿಬ್ಬಂದಿಗೆ ತಿಳಿಸಿದ್ದೇವೆ. ಅವರು ನಿಮಗೆ ಮರಳಿ ಕರೆ ಮಾಡುತ್ತಾರೆ. ಜೀವಕ್ಕೆ ಅಪಾಯವಿದ್ದರೆ ಈಗಲೇ 112 ಗೆ ಕರೆ ಮಾಡಿ. ಸಾಧ್ಯವಾದರೆ, ನೀವು ಎಲ್ಲಿದ್ದೀರಿ ಎಂದು ಹತ್ತಿರದ ಗುರುತಿನ ಸ್ಥಳದೊಂದಿಗೆ ಹೇಳಿ."],["hi-IN","हमने तुरंत अस्पताल स्टाफ को सूचित कर दिया है। वे आपको वापस कॉल करेंगे। जान का खतरा हो तो अभी 112 पर कॉल करें। हो सके तो बताइए आप कहाँ हैं, जैसे पास की कोई पहचान की जगह।"]];
const sosClips = heard => ({ clips: SOS.map(([lang, text]) => ({ lang, text, lazy: true })), text: SOS.map(x => x[1]).join(" "), langSet: true, heard });   // language unknown: say it in 3
async function sosNow(s, key) {                   // # or the Emergency button, at ANY moment of the call
  const heard = (key === "button" ? "Emergency button" : key) + " (emergency)";
  if (s.state === "ESCALATED" && s.urgency === "HIGH") return { ...(await reply(s, "Our staff have been alerted. Please keep your phone with you.")), heard };
  const known = !!s.lang, say = flow.emergencyKey(s, key); s.mode ||= "emergency"; onEscalated(s); db.saveCall(s);   // staff alerted first
  if (known) return { ...(await reply(s, say)), langSet: true, heard };   // already talking in a language: answer in it
  s.lang = "en-IN"; return sosClips(heard);
}
// "Repeat": elderly callers often miss a sentence. Saying "repeat", "what?", "say again", "ಮತ್ತೆ ಹೇಳಿ", "phir se", or pressing 0
// replays the last thing the AI said. It never counts as a misunderstanding.
const REPEAT_EN = /^\W*(please\W+)?((can|could) you\W+)?(repeat( that| it| again)?|say (it |that )?again|come again|once more|one more time|again|pardon( me)?|what|sorry|i (did not|didn'?t) (hear|get|understand)( you| that| it)?)\W*(please)?\W*$/i;
const REPEAT_IN = /^\W*(ಮತ್ತೆ ಹೇಳಿ|ಮತ್ತೊಮ್ಮೆ( ಹೇಳಿ)?|ಇನ್ನೊಮ್ಮೆ( ಹೇಳಿ)?|फिर से( बोलिए| बोलो| कहिए)?|दोबारा( बोलिए| बोलो)?|(phir se|dobara)( boliye| bolo)?)\W*$/i;
const isRepeat = (...t) => t.some(x => x && (REPEAT_EN.test(x) || REPEAT_IN.test(x)));
// In an emergency staff must read the emergency first, not the health problem the caller was booking for a minute ago.
const problemOf = s => s.urgency !== "HIGH" ? s.p.problem || s.reason : s.reason + (s.p.problem ? ` (was calling about: ${s.p.problem})` : "");
function onEscalated(s) {                        // first escalation of a call: record the handoff and alert on-duty staff
  if (s.state !== "ESCALATED") return;
  if (s.handoff) {                               // already waiting for staff: only a new emergency changes that
    if (s.urgency !== "HIGH" || s.handoff.urgency === "HIGH") return;
    const { reason, summary, transcript } = flow.handoff(s); Object.assign(s.handoff, { reason, summary, transcript, problem: problemOf(s) }); esc.upgrade(s.handoff, esc.contacts());
    db.saveEscalation(s.handoff); flow.logGlobal("escalation_upgraded", { handoff: s.handoff.id, reason }); console.log(`STAFF ALERT raised to HIGH: ${hideQuotes(reason)}`); ambulanceFor(s.handoff);
    escalateNow(s.handoff).catch(e => console.error("staff alert failed:", e.message)); notifyFamily(s.handoff, s).catch(e => console.error("family alert failed:", e.message)); return;
  }
  const now = Date.now();                        // timing for the impact page: call start -> staff alert, and caller's words -> staff alert
  s.handoff = { ...flow.handoff(s), token: randomBytes(12).toString("hex"), callStart: s.t0, alertSec: Math.round((now - s.t0) / 100) / 10, detectMs: s.reqAt ? now - s.reqAt : null,
    patient: s.b?.patient?.name || s.p.name || "Unknown", problem: problemOf(s), callerEnd: String(s.phone).slice(-4), callback: s.phone, base: s.base }; handoffs.push(s.handoff);
  esc.open(s.handoff, esc.contacts());               // staff ladder: first contact (or everyone for HIGH) is alerted at once by escalateNow()
  db.saveEscalation(s.handoff); console.log(`STAFF ALERT ${s.handoff.urgency}: ${hideQuotes(s.handoff.reason)}`); ambulanceFor(s.handoff);
  escalateNow(s.handoff).catch(e => console.error("staff alert failed:", e.message));
  if (s.handoff.urgency === "HIGH") notifyFamily(s.handoff, s).catch(e => console.error("family alert failed:", e.message));
}

app.post("/api/start", wrap(async (req, res) => {
  const sid = randomBytes(16).toString("hex");
  const s = (sessions[sid] = flow.newSession(normPhone(req.body.phone))); s.id = sid;
  const fam = flow.phoneFrom(String(req.body.family || "").replace(/\D/g, " "));      // optional family number typed on the call page
  if (fam && fam !== s.phone) set_family({ phone: s.phone, family: fam });
  s.family = get_family({ phone: s.phone });                                        // remembered from earlier calls too
  res.json({ sid, ...menuOut(s) });
}));
const menuOut = s => (s.lastOut = { clips: MENU.map(([lang, text]) => ({ lang, text, lazy: true })), text: MENU.map(x => x[1]).join(" ") });
 
app.post("/api/tts", wrap(async (req, res) => res.json({ audio: await tts(req.body.text, req.body.lang) })));
// ONE conversation function for the browser call page and real phone calls (phone.js):
// caller input in ({ text } typed or a key, { audio, mime }, { silent }, { sos }), what to say out ({ clips | text+audio, heard, done... }).
async function converse(s, body) {
  const o = await turnInner(s, body || {});
  if (o && !o.error && !o.repeat && (o.clips || o.text)) s.lastOut = o;          // remembered for "repeat"
  return o;
}
app.post("/api/turn", wrap(async (req, res) => {
  const s = sessions[req.body.sid]; if (!s || s.channel === "phone") return res.status(404).end();
  s.base = `${req.headers["x-forwarded-proto"] || req.protocol}://${req.headers.host}`;   // for the tracking link when PUBLIC_URL is not set
  const o = await converse(s, req.body);
  if (o.status) return res.status(o.status).json({ error: o.error });
  const share = !o.error && shareFor(s); res.json(share ? { ...o, share } : o);
}));
const HINTS = { attend: "Press 1 for yes, or 2 for no", attendNo: "Press 1 for another day, or 2 to cancel", remindChoice: "Press 1 to confirm, 2 to reschedule, or 3 to cancel", offerChoice: "Press 1 for yes, or 2 for no", payAsk: "Press 1 to pay now by UPI, or 2 to pay at the hospital", confirm: "Press 1 for yes, or 2 for no", rescheduleConfirm: "Press 1 for yes, or 2 for no", cancelConfirm: "Press 1 for yes, or 2 for no", forgetConfirm: "Press 1 to delete everything, or 2 to keep it" };   // what the page's keypad does at these questions
async function turnInner(s, body) {
  const req = { body }, res = { json: o => o };    // each step below returns what to say
  s.reqAt = Date.now();                            // the moment the caller's words reached us
  const again = heard => res.json({ ...s.lastOut, heard, repeat: true });
  const typed = String(req.body.text || "").trim();
  if (s.lastOut && (typed === "0" || isRepeat(typed))) return again(typed === "0" ? "0 (repeat)" : typed);
  if (req.body.text === "#" || req.body.sos) { s.last = Date.now(); return res.json(await sosNow(s, req.body.sos ? "button" : "#")); }   // before the rate limit: an emergency is never refused
  if (s.takeover) return takeoverTurn(s, req.body);   // a staff member is talking to the caller: the AI only carries the words
  if (req.body.silent && s.state === "ESCALATED") {   // waiting for staff: keep listening quietly, but say so honestly when someone accepts or nobody has yet
    s.last = Date.now(); const u = s.handoff && esc.callerUpdate(s.handoff); if (u) db.saveEscalation(s.handoff);
    return res.json(u ? await reply(s, u) : { wait: true });
  }
  const now = Date.now(); s.last = now; s.rate = s.rate.filter(x => now - x < 60000); s.rate.push(now);   // rate limit: 15 turns/minute/call
  if (s.rate.length > 15) return { status: 429, error: "Too many requests, please slow down." };
  if (!s.lang) {                                   // before the conversation: main menu (1 emergency, 2 normal), then "tell us your language"
    const raw = String(req.body.text || "").trim();
    const say = async (t, extra = {}) => res.json({ text: t, audio: await tts(t, "en-IN"), lang: "en-IN", ...extra });
    const emergency = heard => { flow.emergencyKey(s); s.lang = "en-IN"; onEscalated(s); db.saveCall(s); return res.json(sosClips(heard)); };   // skip name/intent, alert staff now
    const miss = (again, heard) => {               // silence or an unclear answer: twice in a row and staff take over, the menu never loops forever
      if (++s.miss < 2) return say(again, { heard });
      if (s.mode) flow.noResponse(s, "MEDIUM", "Could not understand the caller's language after 2 tries");
      else flow.noResponse(s, "HIGH", "No clear answer at the main menu (silent or unclear twice): the caller may be unable to speak");
      s.lang = "en-IN"; onEscalated(s); db.saveCall(s); return res.json(sosClips(heard));
    };
    s.miss ||= 0;
    if (req.body.silent) return miss(s.mode ? ASK_LANG : MENU_AGAIN, "(silence)");
    if (!s.mode && raw === "1") return emergency("1 (emergency)");
    if (!s.mode && raw === "2") { s.mode = "normal"; return say(ASK_LANG, { langSet: true, heard: "2 (normal conversation)" }); }
    const h = req.body.audio ? await hear(req.body)
      : { text: raw.length > 1 ? await translate(raw, "en-IN", "auto").catch(() => raw) : raw, lang: scriptLang(raw) }, { text: heard, lang: spoken } = h;
    if (onlyNoise(req.body, h)) return res.json({ resume: true });
    let sos = flow.menuEmergency(s, [heard, raw]);
    if (!sos && llm.enabled() && !pickLang(heard) && !pickLang(raw) && !isRepeat(heard) && tri.worth("menu", heard, raw)) {   // not a key, not a language: could it be an emergency in other words?
      const r = await tri.triage(heard, { asked: "Press 1 for emergency. Press 2 for normal conversation." }, { timeoutMs: 3000 }); if (r.ok) sos = flow.menuAlarm(s, heard, r.data);
    }
    if (sos?.past) {                                // "my heart attack last year" at the menu: ask if it is happening now, in their language
      s.lang = CODES.includes(spoken) ? spoken : "en-IN"; s.mode ||= "normal";
      const out = await reply(s, flow.menuPast(s, sos.past, HELLO[s.lang])); warm(s.lang); return res.json({ ...out, langSet: true, heard });
    }
    if (!sos && isRepeat(heard)) return again(heard);
    if (sos) {                                      // "I have chest pain", "emergency", "ಎದೆ ನೋವು"... in any language: straight to staff
      const known = CODES.includes(spoken);
      s.lang = known ? spoken : "en-IN"; onEscalated(s); db.saveCall(s);      // staff alerted before we spend time translating
      if (known) return res.json({ ...(await reply(s, sos)), langSet: true, heard });   // reply in the language they spoke
      return res.json(sosClips(heard));
    }
    if (!s.mode) {                                  // caller spoke at the menu instead of pressing a key
      if (/^\W*(one|1)\W*$/i.test(heard)) return emergency(heard);
      if (/^\W*(two|2)\W*$/i.test(heard)) { s.mode = "normal"; return say(ASK_LANG, { langSet: true, heard }); }
      if (!CODES.includes(spoken) || !flow.isRequest(heard)) return miss(MENU_AGAIN, heard);
      s.mode = "normal";                           // "I want to book an appointment for knee pain" at the menu: that is a normal call, in the language they spoke
    }
    const code = pickLang(heard) || pickLang(raw) || (CODES.includes(spoken) ? spoken : null);   // named language first, else the language they spoke in
    if (!code) return miss(ASK_LANG_AGAIN, heard);
    s.lang = code;
    const out = await reply(s, flow.greet(s, HELLO[code], heard)); warm(code); return res.json({ ...out, langSet: true, heard });
  }
  const t0 = Date.now();
  const heardNow = req.body.silent ? { text: "" } : req.body.audio ? await hear(req.body) : { text: await translate(req.body.text || "", "en-IN", s.lang).catch(() => String(req.body.text || "")), lang: scriptLang(String(req.body.text || "")) };
  if (onlyNoise(req.body, heardNow)) return res.json({ resume: true });
  const said = heardNow.text || "";
  const asked = flow.langSwitch(said) || flow.langSwitch(req.body.text);                 // "speak in Hindi": switch now
  s.otherLang = CODES.includes(heardNow.lang) && heardNow.lang !== s.lang && said.trim().split(/\s+/).length >= 3 ? (s.otherLang?.code === heardNow.lang ? { code: heardNow.lang, n: s.otherLang.n + 1 } : { code: heardNow.lang, n: 1 }) : null;
  const auto = s.otherLang?.n >= 2 && s.state !== "ESCALATED" ? s.otherLang.code : null;   // spoke another language twice in a row: follow them
  if ((asked || auto) && (asked || auto) !== s.lang) {
    const to = asked || auto; s.lang = to; s.otherLang = null; flow.logUnderstanding(s, { by: "language_change", to });
    if (asked) { const out = await reply(s, `Okay, I will speak in ${flow.LANG_NAMES[to]}. ` + flow.lastAiText(s)); warm(to); return res.json({ ...out, heard: said, langSet: true }); }
    warm(to);
  }
  if (said.trim() && isRepeat(said)) return again(said);
  s.downs = heardNow.down ? (s.downs || 0) + 1 : 0;   // twice in a row: a person has to call back
  s.quiet = said.trim() || heardNow.down ? 0 : (s.quiet || 0) + 1;   // 3 silences in a row mid-call: the caller may have collapsed, so staff are alerted
  let late = null;
  let en = said.trim() ? (llm.enabled() ? await llm.handleTurn(flow, s, said, req.body.text, undefined, tri.triage, tri.worth).then(r => { late = r.late; return r.en; }) : flow.handle(s, said, req.body.text))   // rules first; the LLM only when they do not understand
    : s.step === "safetyCheck" ? flow.noResponse(s, "HIGH", "No answer to 'Is this happening right now?'")   // silence is never a no
    : s.step === "payAsk" ? flow.payUnclear(s)       // the booking is done: silence at the payment question just means "pay at the hospital"
    : s.downs >= 2 ? flow.noResponse(s, "MEDIUM", "The speech service is down, so the AI cannot understand this caller. Please call back.")
    : s.quiet >= 3 ? flow.noResponse(s, "HIGH", "Caller went silent during the call (3 times in a row): possible collapse")
    : flow.fail(s, "Sorry, I could not hear you clearly. Please say it again, or type your answer.");
  onEscalated(s); sendLandmark(s).catch(e => console.error("landmark SMS failed:", e.message));
  if (s.otpNeeded) {                               // privacy: an SMS code before showing or changing existing bookings (web page only; real phone calls use the caller ID)
    s.otpNeeded = false; const code = String(randomInt(1000, 10000)); s.otp = { code, exp: Date.now() + 10 * 60000, tries: 0 };
    sendSMS(s.phone, `JanMitra Health code: ${code}. Valid for 10 minutes. Do not share it with anyone.`, "JanMitra Health code: ****").catch(() => {});
  }
  if (s.payNeeded) { const tk = s.payNeeded; s.payNeeded = null; sendPayment(s, tk).catch(e => console.error("payment SMS:", e.message)); }
  let sent = false, alarm = null;
  if (late) late.then(async t => {                 // the emergency check runs beside the reply, so ordinary turns are not slower
    if (!t.ok) return flow.logUnderstanding(s, { by: "emergency_check_failed", reason: t.reason });
    const say = flow.lateAlarm(s, said, t.data); if (!say) return;
    console.log(`EMERGENCY CHECK ${t.data.emergency} ${t.ms}ms (beside the reply)`); onEscalated(s); db.saveCall(s);      // staff first
    if (!sent) alarm = say; else (s.staffQ ||= []).push({ ...(await reply(s, say)), urgent: true });      // reply already on its way: the caller's page or phone picks this up next
  }).catch(e => console.error("emergency check:", e.message));
  const t1 = Date.now(); let out = await reply(s, en); while (alarm) { const a = alarm; alarm = null; out = await reply(s, a); } sent = true;   // replaced before the caller hears it
  const hint = !s.done && HINTS[s.step]; if (hint) { out.keys = true; out.keyHint = hint; }   // the page's keypad answers 1 or 2
  console.log(`TIMING speech-to-text ${t1 - t0}ms | translate+voice ${Date.now() - t1}ms`);
  db.saveCall(s); db.setReminders(flow.reminders);
  if (s.done) finishCall(s).catch(() => {});                  // call ended naturally: send the summary SMS right away
  return res.json({ ...out, heard: said });
}
 
// ---------- Real phone calls (Twilio, phone.js): the same converse() as the browser. Without Twilio keys these routes answer 503. ----------
const phone = phoneLib.createPhone({
  fetch: (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(15000) }),
  converse, session: sid => sessions[sid], sessions: () => sessions,
  async start(s, outId) {                          // our own call answered: an offer call starts with the offer; anything else with the menu
    const c = outId && outbound.find(o => o.id === outId && o.status === "ringing");
    if (!c) return menuOut(s);
    c.status = "answered"; s.lang = c.lang; s.p.name = c.name;
    if (c.kind === "offer") { RB.answered(c.offer.ref); return reply(s, flow.startOfferCall(s, c.offer)); }
    if (c.kind === "attend") { AT.answered(c.apptId); return reply(s, flow.startAttendCall(s, c.apptId)); }
    return reply(s, flow.startReminderCall(s, c.apptId));
  },
  newCall(num, callSid) {
    const sid = randomBytes(16).toString("hex"), s = (sessions[sid] = flow.newSession(normPhone(num)));
    Object.assign(s, { id: sid, channel: "phone", callSid, verified: true, base: process.env.PUBLIC_URL });   // the real caller number is the caller ID
    s.family = get_family({ phone: s.phone }); flow.logGlobal("phone_call_started", { call: sid, phone: "…" + s.phone.slice(-4) }); return s;
  },
  voice: c => tts(c.text, c.lang),
  pending: s => { const q = s.staffQ || []; s.staffQ = []; return q.length ? { clips: q.flatMap(x => x.clips) } : null; },   // staff takeover messages for phone callers
  say: (s, en) => reply(s, en),
  contacts: () => esc.contacts().filter(c => c.phone).map(c => ({ ...c, phone: normPhone(c.phone) })),
  summary: s => { const k = esc.card(s.handoff || {}); return `JanMitra Health ${k.urgency || ""} alert. Patient ${k.patient}. Problem: ${String(k.problem || "not known").slice(0, 120)}. Location: ${String(k.location).slice(0, 80)}.`; },
  accept: (s, name) => { const h = s.handoff, r = esc.accept(h, name); if (r.ok) { db.saveEscalation(h); flow.logGlobal("staff_accepted", { handoff: h.id, by: name, sec: h.acceptSec, via: "phone" }); } return r; },
  finish: s => { finishCall(s).catch(() => {}); },
  log: (e, x) => flow.logGlobal(e, x),
});
setInterval(() => phone.store.sweep(), 60000);
// ---------- Stage 7: doctor unavailable (mass rebooking) and the smart waitlist (rebook.js) ----------
RB.setup({
  contact(o) {                                     // ring the patient: the browser call page (demo) and, when Twilio is set up, their real phone
    const c = { id: randomBytes(8).toString("hex"), phone: normPhone(o.phone), name: o.name, lang: o.lang || "en-IN", kind: "offer", offer: o, status: "ringing", ts: Date.now() };
    outbound.push(c); flow.logGlobal("offer_call_ringing", { ref: o.ref, kind: o.kind, to: "…" + c.phone.slice(-4) });
    if (phoneLib.configured()) phone.callMe(c.phone, c.id).then(r => { if (!r.ok) console.log("offer call failed:", r.error); }).catch(e => console.error("offer call:", e.message));
  },
  notify: (to, text, lang) => smsText(text, lang || "en-IN").then(b => sendSMS(normPhone(to), b)).catch(e => console.error("rebook SMS:", e.message)),
  log: (e, x) => flow.logGlobal(e, x),
});
// ---------- "Are you coming today?" (attend.js) ----------
AT.setup({
  async sms(a, r) {
    const pub = (process.env.PUBLIC_URL || "").replace(/\/$/, ""), link = `${pub || "http://localhost:" + (process.env.PORT || 3000)}/coming.html?t=${r.token}`, open = pub && reachable(link);
    if (!open) console.log("Yes/No page (opens only on this computer until PUBLIC_URL is set):", link);
    return sendSMS(normPhone(a.phone), await smsText(AT.smsText(a, open), a.lang || "en-IN") + (open ? " " + link : ""), "Are you coming? " + a.id);
  },
  call(a) {                                        // the browser call page (demo) and, when Twilio is set up, the real phone
    const c = { id: randomBytes(8).toString("hex"), phone: normPhone(a.phone), name: AT.manager(a), lang: a.lang || "en-IN", kind: "attend", apptId: a.id, status: "ringing", ts: Date.now() };
    for (const o of outbound) if (o.status === "ringing" && o.apptId === a.id) o.status = "missed";
    outbound.push(c); if (phoneLib.configured()) phone.callMe(c.phone, c.id).then(r => { if (!r.ok) console.log("attendance call failed:", r.error); }).catch(e => console.error("attendance call:", e.message));
  },
  cancelled(a) { flow.unschedule(a.id); db.setReminders(flow.reminders); },
  tell: (a, was) => smsText(`JanMitra Health: your appointment with ${AT.what(a)} is cancelled because ${was === "no" ? "you told us you are not coming" : "we could not reach you"}. Please call us to book again.`, a.lang || "en-IN").then(b => sendSMS(normPhone(a.phone), b)).catch(e => console.error("attendance SMS:", e.message)),
  log: (e, x) => flow.logGlobal(e, x),
});
const attendTick = () => { try { AT.tick(); for (const c of outbound) if (c.kind === "attend" && c.status === "ringing" && AT.get(c.apptId)?.status !== "calling") c.status = "missed"; } catch (e) { console.error("attendance check:", e.message); } };
setInterval(attendTick, 3000);
const COMING_UI = { yes: "Yes, coming", no: "No, not coming", sure: "The time will be given to another patient. Cancel the appointment?", cancel: "Yes, cancel it", back: "No, keep it", thanks: "Thank you. We will see you then.", cancelled: "The appointment is cancelled. To choose another day, please call us.", closed: "This question is no longer open. Please call us if you need help.", sick: "If you feel very unwell now, call 112." };
app.get("/api/coming/:token", wrap(async (req, res) => {   // the patient's Yes/No page (secret link from the SMS)
  const v = AT.page(req.params.token); if (!v) return res.status(404).json({ error: "This link is not valid." });
  const T = x => translate(x, v.lang).catch(() => x), ui = Object.fromEntries(await Promise.all(Object.entries(COMING_UI).map(async ([k, x]) => [k, await T(x)])));
  const { id, ...pub } = v; res.json({ ...pub, question: (await Promise.all(sentences(v.question).map(T))).join(" "), ui });
}));
app.post("/api/coming", (req, res) => {
  const v = AT.page(String(req.body.token || "")); if (!v) return res.status(404).json({ ok: false });
  const r = ["yes", "no", "cancel"].includes(req.body.answer) ? AT.answer(v.id, req.body.answer, "sms link") : { ok: false }; res.json({ ok: r.ok, status: AT.page(req.body.token).status });
});
app.get("/api/staff/attendance", (_, res) => res.json(AT.staffView()));
app.post("/api/staff/attendance/free", (req, res) => res.json(AT.free(String(req.body.id || ""), req.staff)));
app.post("/api/staff/attendance/coming", (req, res) => res.json({ ok: AT.came(String(req.body.id || ""), req.staff).ok }));
app.post("/api/staff/attendance/demo", (req, res) => {   // demo button on the call page: the AI asks "Are you coming?" now, only for the number typed there. No SMS.
  const last = String(req.body.phone || "").replace(/\D/g, "").slice(-10); if (last.length < 10) return res.json({ ok: false, reason: "Type your phone number in the box first." });
  const a = upcoming_appointments().map(x => get_appointment({ id: x.id })).find(x => x.phone.replace(/\D/g, "").endsWith(last) && AT.startOf(x) > Date.now());
  if (!a) return res.json({ ok: false, reason: "This number has no upcoming appointment. Book one first, then try again." });
  AT.askNow(a); res.json({ ok: true });
});
setInterval(() => { try { RB.tick(); for (const c of outbound) if (c.kind === "offer" && c.status === "ringing" && !["calling", "offered"].includes(RB.status(c.offer.ref))) c.status = "missed"; } catch (e) { console.error("rebook tick:", e.message); } }, 2000);
app.get("/api/staff/evaluation", (_, res) => {     // results of the last "npm run evaluate" (never made up: no file, no numbers)
  try { res.json({ ok: true, ...JSON.parse(readFileSync("eval-results.json", "utf8")) }); } catch { res.json({ ok: false, reason: "No evaluation yet. Run: npm run evaluate" }); }
});
app.get("/api/staff/rebook", (_, res) => res.json(RB.state()));
app.get("/api/staff/rebook/preview", (req, res) => res.json(RB.preview({ doctorId: String(req.query.doctorId || ""), date: String(req.query.date || "") })));
app.post("/api/staff/rebook", (req, res) => {    // staff confirmed: doctor unavailable on that date, contact every affected patient
  if (req.body.confirm !== true) return res.status(400).json({ ok: false, reason: "Please confirm first." });
  res.json(RB.start({ doctorId: String(req.body.doctorId || ""), date: String(req.body.date || ""), by: req.staff }));
});
app.post("/api/staff/waitlist", (req, res) => res.json(RB.join(req.body || {})));
app.post("/api/staff/followup/done", (req, res) => res.json(RB.followDone(String(req.body.ref || ""), req.staff)));
app.use("/twilio", express.urlencoded({ extended: false }));
const twiml = f => async (req, res) => {           // every Twilio request is checked: signed with our Auth Token for this exact URL
  if (!phoneLib.configured()) return res.status(503).type("text/plain").send("Phone calls are not set up: add the Twilio settings and PUBLIC_URL to .env");
  if (!phone.verify(req.get("X-Twilio-Signature"), phone.url(req.originalUrl), req.body || {})) return res.status(403).type("text/plain").send("Invalid Twilio signature");
  try { res.type("text/xml").send(await f(req.query, req.body || {})); }
  catch (e) { console.error("PHONE ERROR:", e.message); res.type("text/xml").send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, I had a problem. If this is an emergency, call 112 now.</Say>${req.query.sid ? `<Redirect method="POST">${phone.url("/twilio/heard?sid=" + encodeURIComponent(req.query.sid) + "&amp;silent=1")}</Redirect>` : ""}</Response>`); }
};
app.post("/twilio/voice", twiml((q, p) => phone.voice(p, q)));
app.post("/twilio/key", twiml((q, p) => phone.key(q, p)));
app.post("/twilio/heard", twiml((q, p) => phone.heard(q, p)));
app.post("/twilio/screen", twiml(q => phone.screen(q)));
app.post("/twilio/screened", twiml((q, p) => phone.screened(q, p)));
app.post("/twilio/dialed", twiml((q, p) => phone.dialed(q, p)));
app.post("/twilio/status", twiml((q, p) => { phone.status(p); return '<?xml version="1.0" encoding="UTF-8"?><Response/>'; }));
app.get("/twilio/audio/:file", wrap(async (req, res) => {   // short-lived voice links for <Play>
  const p = phone.store.get(req.params.file.replace(/\.wav$/, "")); const a = p && await p;
  if (!a) return res.status(404).end();
  res.type("audio/wav").send(Buffer.from(a, "base64"));
}));
app.post("/api/supervisor/call-me", wrap(async (req, res) => {   // logged-in staff: "Call me" rings this phone with the AI receptionist
  const d = String(req.body.phone || "").replace(/\D/g, ""); if (d.length < 10) return res.status(400).json({ ok: false, error: "Enter a 10 digit phone number" });
  const r = await phone.callMe(normPhone(d)); flow.logGlobal("staff_call_me", { by: req.staff, to: "…" + d.slice(-4), ok: r.ok });
  res.status(r.ok ? 200 : 503).json(r);
}));

// ---------- Staff takeover: staff talk to the caller through JanMitra. Staff speak or type in English; the caller hears it in their
// language in the same voice; the caller's words reach staff in English. Works for the browser call page and real phone calls. ----------
const tnote = (s, who, text, by) => (s.transcript ||= []).push({ ts: new Date().toISOString(), who, text, ...(by ? { by } : {}) });
async function queueStaff(s, en, by) {             // translate + voice now, the caller's page (or phone.js) picks it up
  const out = await reply(s, en); (s.staffQ ||= []).push({ ...out, by }); tnote(s, "staff", en, by); return out;
}
async function takeoverTurn(s, body) {
  s.last = Date.now(); const by = s.takeover.by;
  if (body.silent || (!body.audio && !String(body.text || "").trim())) return { wait: true, takeover: by };
  const h = body.audio ? await hear(body) : { text: await translate(String(body.text), "en-IN", s.lang).catch(() => String(body.text)) };
  const said = String(h.text || "").trim(); if (!said) return { wait: true, takeover: by };
  tnote(s, "caller", said);
  const rf = safetyCheck([said, body.text]);         // safety still runs on every caller turn: a new emergency is recorded and alerted at once
  if (rf && !rf.past && (s.state !== "ESCALATED" || (rf.urgency === "HIGH" && s.urgency !== "HIGH"))) {
    s.state = "ESCALATED"; s.urgency = rf.urgency; s.reason = `${rf.label} (said to staff during takeover): "${rf.matched}"`;
    onEscalated(s); if (s.handoff) { esc.accept(s.handoff, by); db.saveEscalation(s.handoff); }
    tnote(s, "ai", `⚠ Emergency words detected: ${rf.label}. Escalation recorded, ${by} is on the line.`);
  }
  db.saveCall(s); return { wait: true, takeover: by, heard: said };
}
const liveCall = id => { const s = sessions[id]; return s && !s.finished && s.lang ? s : null; };
app.post("/api/supervisor/takeover", wrap(async (req, res) => {
  const s = liveCall(req.body.call); if (!s) return res.status(404).json({ ok: false, reason: "This call is not live (or is still choosing a language)." });
  if (s.takeover && s.takeover.by !== req.staff) return res.json({ ok: false, reason: `Already taken over by ${s.takeover.by}` });
  if (!s.takeover) {
    s.takeover = { by: req.staff, at: Date.now() }; flow.logGlobal("staff_takeover", { call: s.id, by: req.staff });
    if (s.handoff && !s.handoff.acceptedAt) { esc.accept(s.handoff, req.staff); db.saveEscalation(s.handoff); }
    await queueStaff(s, `Hello, I am ${req.staff} from the hospital. I am here to help you now. Please tell me what is happening.`, req.staff);
  }
  res.json({ ok: true });
}));
app.post("/api/supervisor/say", wrap(async (req, res) => {   // staff speak (audio) or type: in English, or any language (translated)
  const s = liveCall(req.body.call); if (!s || s.takeover?.by !== req.staff) return res.status(409).json({ ok: false, reason: "Take over the call first." });
  const en = req.body.audio ? (await stt(req.body.audio, req.body.mime)).text : String(req.body.text || "").trim() && await translate(String(req.body.text).slice(0, 400), "en-IN", "auto").catch(() => String(req.body.text));
  if (!String(en || "").trim()) return res.json({ ok: false, reason: "Nothing heard. Please say it again." });
  await queueStaff(s, String(en).slice(0, 400), req.staff); res.json({ ok: true, heard: en });
}));
app.post("/api/supervisor/handback", wrap(async (req, res) => {
  const s = liveCall(req.body.call); if (!s || !s.takeover) return res.json({ ok: false, reason: "Not taken over." });
  const by = s.takeover.by; await queueStaff(s, "Thank you. You are now back with the hospital's AI assistant. How else can I help you?", by);
  s.takeover = null; flow.logGlobal("staff_handback", { call: s.id, by: req.staff }); res.json({ ok: true });
}));
app.get("/api/staff-msgs", (req, res) => {          // the caller's page asks for staff messages (the session id is a secret random value)
  const s = sessions[String(req.query.sid || "")]; if (!s || s.channel === "phone") return res.status(404).end();
  const q = s.staffQ || []; s.staffQ = [];
  res.json({ takeover: s.takeover?.by || null, urgent: q.some(x => x.urgent), ...(shareFor(s) ? { share: shareFor(s) } : {}), clips: q.flatMap(x => x.clips), text: q.map(x => x.text).join(" ") });
});

// ---------- Live location (emergencies only, with the caller's permission) ----------
function shareFor(s) {                             // tells the caller's page to ask for the location: in a HIGH emergency, or when an ambulance is coming
  const h = s.handoff; return h && !h.handled && (s.urgency === "HIGH" || AMB.isActive(h)) ? { id: h.id, t: h.token, ...(AMB.enabled() ? { amb: true } : {}) } : null;
}
const findTrack = (id, t) => handoffs.find(h => h.id === id && h.token && h.token === t);
app.post("/api/location", (req, res) => {         // the caller's page sends its position every few seconds
  const h = findTrack(req.body.id, req.body.t); if (!h) return res.status(404).json({ error: "unknown emergency" });
  const coming = AMB.isActive(h), age = Date.now() - Date.parse(h.ts);   // while an ambulance is on its way it still needs the position (at most an hour)
  if ((h.handled && !coming) || age > (coming ? 2 : 1) * SHARE_MS) return res.json({ stop: true });
  const lat = +req.body.lat, lng = +req.body.lng, acc = Math.round(+req.body.acc || 0);
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return res.status(400).json({ error: "bad position" });
  if (!h.loc) flow.logGlobal("location_shared", { handoff: h.id, acc });
  h.loc = { lat, lng, acc, ts: Date.now() }; AMB.located(h); db.saveEscalation(h); res.json({ ok: true });
  if (!h.handled) sendMapLink(h).catch(e => console.error("map link SMS failed:", e.message));
});
// The caller's position as a Google Maps link, straight to family and staff: opens on any phone, no server link needed.
// Live: a new link each time the caller moves more than MOVE_M (at most once a minute, MAX_MAP_SMS per emergency), or when a
// much more exact position arrives. With a public server address (PUBLIC_URL / deployed), the first SMS also has the live map page.
const MOVE_M = 150, MAP_GAP_MS = (+process.env.MAP_SMS_GAP_SECONDS || 60) * 1000, MAX_MAP_SMS = 10;
const metres = (a, b) => { const r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2)); };
async function sendMapLink(h) {
  const l = h.loc, last = h.mapLast, n = h.mapSent || 0; if (!l || n >= MAX_MAP_SMS) return;
  if (last) {
    const moved = metres(last, l) > Math.max(MOVE_M, l.acc || 0), sharper = last.acc > 200 && l.acc && l.acc <= 100;
    if (!(moved || sharper) || Date.now() - last.at < MAP_GAP_MS) return;
  }
  h.mapSent = n + 1; h.mapLast = { lat: l.lat, lng: l.lng, acc: l.acc, at: Date.now() }; db.saveEscalation(h);
  const map = `https://maps.google.com/?q=${l.lat.toFixed(6)},${l.lng.toFixed(6)}`, near = l.acc ? ` (within about ${l.acc} m)` : "";
  const s = Object.values(sessions).find(x => x.handoff === h), name = s?.p.name || (h.patient && h.patient !== "Unknown" ? h.patient : "the caller");
  const prose = `JanMitra Health: ${n ? "Updated location of" : "Location of"} ${name}${near}:`, live = n ? "" : liveLoc(h, s, " Live map: ");
  for (const c of esc.contacts()) await sendSMS(normPhone(c.phone), `${prose} ${map}${live}`, null, true);
  if (s?.family && s.family !== s.phone && !isStaffPhone(normPhone(s.family))) await sendSMS(s.family, `${await smsText(prose, s.lang || "en-IN")} ${map}${live}`, null, true);
  flow.logGlobal("map_link_sent", { handoff: h.id, acc: l.acc, n: h.mapSent });
}
app.get("/api/track/:id", (req, res) => {          // staff tracking page (secret link from the alert SMS)
  const h = findTrack(req.params.id, req.query.t); if (!h) return res.status(404).json({ error: "This tracking link is not valid." });
  if (Date.now() - Date.parse(h.ts) > TRACK_MS || (h.handledAt && Date.now() - Date.parse(h.handledAt) > 30 * 60000)) return res.status(410).json({ error: "This tracking link has expired." });
  res.json({ name: h.name, urgency: h.urgency, reason: h.reason, landmark: h.landmark || "", loc: h.loc || null, ts: h.ts, handled: !!h.handled, ambulance: AMB.status(h)?.label || "", now: Date.now() });
});

// ---------- Ambulance agency, demo (ambulance.js): a HIGH emergency and its live location reach the agency's own screen at once ----------
function ambulanceFor(h) { if (AMB.enabled() && AMB.auto(h)) askAmbulance(h, "automatic"); }
function askAmbulance(h, by) {
  const r = AMB.request(h, by); if (!r.ok) return r;
  db.saveEscalation(h); flow.logGlobal("ambulance_requested", { handoff: h.id, by }); console.log(`AMBULANCE AGENCY (demo): request sent for ${h.id}`); return r;
}
async function tellAmbulance(h) {                  // the caller hears it in their language; if the call has ended, one SMS (not for "arrived")
  const en = AMB.callerText(h); if (!en) return;
  const s = Object.values(sessions).find(x => x.handoff === h && !x.finished && x.lang && Date.now() - (x.last || 0) < 60000);
  if (s) {
    if (h.amb.state === "coming" && !h.loc && !h.landmark) s.step = "landmark";   // the next words are kept as the place
    const out = await reply(s, en); (s.staffQ ||= []).push(out); tnote(s, "ai", en); db.saveCall(s);
  } else if (h.callback && h.amb.state !== "arrived") await sendSMS(h.callback, `JanMitra Health: ${await smsText(en, h.lang || "en-IN")}`, null, true);
}
const ambulanceAct = (kind, by) => (req, res) => {
  const h = handoffs.find(x => x.id === req.body.id); if (!h || !AMB.enabled() || (kind !== "request" && !h.amb)) return res.status(404).json({ ok: false, reason: "not found" });
  const who = req[by], r = kind === "request" ? askAmbulance(h, who) : kind === "accept" ? AMB.accept(h, handoffs) : AMB[kind](h, who);
  if (r.ok && kind !== "request") { db.saveEscalation(h); flow.logGlobal("ambulance_" + kind, { handoff: h.id, by: who, vehicle: h.amb.vehicle }); tellAmbulance(h).catch(e => console.error("ambulance message failed:", e.message)); }
  res.json(r);
};
app.get("/api/ambulance/state", (req, res) => {
  const now = Date.now(), list = handoffs.filter(h => h.amb && now - h.amb.at < 24 * 36e5).reverse();
  res.json({ now, name: req.agent, requests: [...list.filter(AMB.isActive), ...list.filter(h => !AMB.isActive(h)).slice(0, 8)].map(h => AMB.view(h, now)) });
});
for (const k of ["accept", "decline", "arrived", "done"]) app.post("/api/ambulance/" + k, ambulanceAct(k, "agent"));
app.post("/api/supervisor/ambulance/request", ambulanceAct("request", "staff"));
app.post("/api/supervisor/ambulance/cancel", ambulanceAct("cancel", "staff"));

async function finishCall(s) {                  // sends the summary SMS ONCE and saves the call; safe to call repeatedly
  if (s.finished) return; s.finished = true;
  if (s.forgot) { db.saveCall(s); flow.logGlobal("call_ended", {}); return; }   // "delete my data": no summary SMS and nothing saved again
  if (s.attendId) AT.callEnded(s.attendId);         // "Are you coming?" was not answered: staff see it, the booking stays
  if (s.b?.offer && !s.b.offerDone) RB.callEnded(s.b.offer.ref);   // an offer call ended without a yes or no: staff follow up
  try {
    if (s.p.name) {
      const notes = (s.p.notes || []).slice(-4).map(x => x.slice(0, 220)).join(" ");   // what the AI told the caller during the call
      const summary = `JanMitra Health: Hi ${s.p.name}, here is a summary of your call. ${notes || "We have noted your call."}${s.state === "ESCALATED" ? " A staff member will contact you." : ""}`;
      await sendSMS(s.phone, await smsText(summary, s.lang || "en-IN"));
    }
  } catch (e) { console.error("finishCall:", e.message); }
  try { db.saveCall(s); } catch {} flow.logGlobal("call_ended", { call: s.id });
}
app.post("/api/end", wrap(async (req, res) => {          // End call button
  const s = sessions[req.body.sid];
  if (s) { await finishCall(s); delete sessions[req.body.sid]; }
  res.json({ ok: true });
}));
setInterval(() => { for (const [id, s] of Object.entries(sessions)) if (Date.now() - (s.last || s.t0) > 180000) finishCall(s).finally(() => delete sessions[id]); }, 30000);   // caller closed the tab: still send the SMS
 
// ---------- Reminders (daily 9am hook) ----------
async function remind(force = false) {          // sends due appointment reminders and post-visit follow-ups in the caller's language
  let n = 0;
  for (const r of flow.reminders) {
    if (r.sent || (!force && r.sendAt > Date.now())) continue;
    if (r.type === "call") {                       // outbound reminder call: ring the browser demo (stale ones are skipped unless forced)
      r.sent = true; if (!force && r.sendAt < Date.now() - 15 * 60000) continue;
      outbound.push({ id: "O" + Date.now().toString(36) + n, phone: r.phone, lang: r.lang, name: r.name, apptId: r.apptId, status: "ringing" });
      flow.logGlobal("outbound_call_ringing", { to: "..." + r.phone.slice(-4), appt: r.apptId }); n++; continue;
    }
    const text = await smsText(r.text, r.lang);
    await sendSMS(r.phone, text); r.sent = true; n++; flow.logGlobal("sms:" + r.type, { to: "..." + r.phone.slice(-4), appt: r.apptId });
  }
  db.setReminders(flow.reminders);
  return n;
}
cron.schedule("* * * * *", () => remind(false));
cleanOld(); setInterval(cleanOld, 3600000);       // KEEP_CALL_DAYS: at every start, then every hour
app.post("/api/test-reminders/call", (req, res) => {   // demo button: the AI reminder call rings now, only for the number typed on the call page. No SMS, and the real reminders stay as they are.
  const last = String(req.body.phone || "").replace(/\D/g, "").slice(-10); if (last.length < 10) return res.json({ ok: false, reason: "Type your phone number in the box first." });
  const a = upcoming_appointments().map(x => get_appointment({ id: x.id })).find(x => x.phone.replace(/\D/g, "").endsWith(last));
  if (!a) return res.json({ ok: false, reason: "This number has no upcoming appointment. Book one first, then try again." });
  for (const c of outbound) if (c.status === "ringing" && c.kind !== "offer" && c.phone === a.phone) c.status = "missed";
  outbound.push({ id: "O" + randomBytes(8).toString("hex"), phone: a.phone, lang: a.lang || "en-IN", name: a.bookedBy ? a.bookedBy.split(",")[0] : a.name, apptId: a.id, status: "ringing" });
  flow.logGlobal("outbound_call_ringing", { to: "..." + last.slice(-4), appt: a.id, demo: true }); res.json({ ok: true });
});
app.post("/api/test-reminders", wrap(async (_, res) => res.json({ ok: true, sent: await remind(true) })));   // demo: send everything now
 
app.get("/api/test-sms", wrap(async (req, res) => {          // local test: http://localhost:3000/api/test-sms?to=9876543210
  if (!["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.ip)) return res.status(403).end();
  const st = await sendSMS(normPhone(req.query.to), "JanMitra Health: this is a test message."); res.send(`Result: ${st}. See the terminal for details, and the Messages panel on the supervisor page.`);
}));
 
// ---------- Outbound reminder calls (browser demo: the page rings; Answer starts the AI call) ----------
app.get("/api/outbound/ringing", (req, res) => {
  const last = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
  const c = last.length === 10 ? outbound.find(o => o.status === "ringing" && o.phone.replace(/\D/g, "").endsWith(last)) : null;   // never reveal a name without the matching phone number
  res.json({ call: c ? { id: c.id, name: c.name, kind: c.kind || "reminder" } : null });
});
app.post("/api/outbound/answer", wrap(async (req, res) => {
  const c = outbound.find(o => o.id === req.body.id && o.status === "ringing"); if (!c) return res.status(404).json({ error: "call not found" });
  c.status = "answered"; const sid = randomBytes(16).toString("hex"), s = (sessions[sid] = flow.newSession(c.phone));
  s.id = sid; s.lang = c.lang; s.p.name = c.name; s.verified = true;   // the hospital called this number
  if (c.kind === "offer") { RB.answered(c.offer.ref); return res.json({ sid, ...(await reply(s, flow.startOfferCall(s, c.offer))), keys: true, keyHint: HINTS.offerChoice }); }
  if (c.kind === "attend") { AT.answered(c.apptId); return res.json({ sid, ...(await reply(s, flow.startAttendCall(s, c.apptId))), keys: true, keyHint: HINTS.attend }); }
  res.json({ sid, ...(await reply(s, flow.startReminderCall(s, c.apptId))), keys: true, keyHint: HINTS.remindChoice });
}));
app.post("/api/outbound/decline", (req, res) => { const c = outbound.find(o => o.id === req.body.id); if (c) { c.status = "declined"; if (c.kind === "offer") RB.callEnded(c.offer.ref, "Declined the call"); if (c.kind === "attend") AT.callEnded(c.apptId, "Declined the call"); flow.logGlobal("outbound_call_declined", { call: c.id }); } res.json({ ok: true }); });
 
// ---------- Supervisor dashboard API ----------
app.get("/api/supervisor/state", (_, res) => {
  const now = Date.now(), live = Object.values(sessions).map(x => ({ id: x.id, name: x.p.name || "(identifying)", lang: x.lang, state: x.state, step: x.step, urgency: x.urgency || "", started: x.t0, last: x.last || x.t0, live: !x.finished && now - (x.last || x.t0) < 120000, dir: x.dir || "inbound", channel: x.channel || "web", takeover: x.takeover?.by || null, phone: String(x.phone).slice(-4), transcript: (x.transcript || []).slice(-30) }));   // live transcript, in English
  res.json({ now, ambulance: AMB.enabled(), calls: [...live, ...db.recentCalls(40).filter(c => !sessions[c.id])], escalations: [...handoffs].reverse().map(h => ({ ...staffView(h), esc: h.esc ? { round: h.esc.round, sent: h.esc.sent.slice(-6).map(x => ({ to: x.to })) } : null, status: esc.status(h, now), card: esc.card(h), ambulance: AMB.enabled() ? AMB.status(h, now) || { state: "none" } : null })), audit: maskDeep(flow.audit.slice(-200).reverse()), messages: db.recentMessages(30) });
});
app.get("/api/supervisor/bookings", (_, res) => res.json({ now: Date.now(), today: dkey(new Date()), bookings: all_bookings().map(a => ({ ...a, attend: a.status === "booked" ? AT.label(get_appointment({ id: a.id })) : null })) }));   // appointments on the staff dashboard
app.get("/api/supervisor/track", (req, res) => {   // the location link is made only when a logged-in staff member opens it, and that is written in the log
  const h = handoffs.find(x => x.id === req.query.id); if (!h?.token) return res.status(404).send("This emergency has no location link.");
  flow.logGlobal("staff_opened_location", { handoff: h.id, by: req.staff }); res.redirect(`/track.html?id=${encodeURIComponent(h.id)}&t=${h.token}`);
});
// ---------- Payment (pay.js): the caller said "pay now" -> UPI details by SMS. Staff check the money and mark it paid. ----------
async function sendPayment(s, token) {
  const T = x => smsText(x, s.lang || "en-IN"), pub = (process.env.PUBLIC_URL || "").replace(/\/$/, ""), link = `${pub || "http://localhost:" + (process.env.PORT || 3000)}/pay.html?t=${token}`;
  const open = pub && reachable(link); if (!open) console.log("Payment page (opens only on this computer until PUBLIC_URL is set):", link);
  const st = await sendSMS(s.phone, await PAY.smsBody(token, open ? link : null, T), `Payment details for ${PAY.view(token).appts.map(a => a.id).join(", ")}`);
  if (st === "failed") PAY.setPay(PAY.view(token).appts.map(a => a.id), "hospital");
  flow.logGlobal("payment_sms", { call: s.id, status: st });
  await payUI(PAY.view(token));                    // translate the page now, so it opens at once
}
async function payUI(v) {                          // the page's words in the caller's language, a few at a time so Sarvam does not rate-limit us
  const all = Object.entries({ ...PAY.UI, speech: PAY.speech(v) }), out = {};
  for (let i = 0; i < all.length; i += 6) await Promise.all(all.slice(i, i + 6).map(async ([k, x]) => { out[k] = await translate(x, v.lang).catch(() => x); }));
  return out;
}
async function sendReceipts() { for (const r of PAY.newReceipts()) flow.logGlobal("payment_receipt", { status: await sendSMS(r.phone, await PAY.receiptSms(r.token, x => smsText(x, r.lang))) }); }
app.get("/api/pay/:token", wrap(async (req, res) => {   // the patient's payment page (the token is a secret random value from the SMS)
  const v = PAY.view(req.params.token); if (!v) return res.status(404).json({ error: "This payment link is not valid." });
  const pub = process.env.PUBLIC_URL || "";
  res.json({ ...v, base: pub && reachable(pub) ? pub.replace(/\/$/, "") : null, ...(req.query.ui === "0" ? {} : { ui: await payUI(v) }) });   // the page asks again every few seconds without the words
}));
app.post("/api/pay/claim", (req, res) => {          // "I have paid": only a claim. Staff confirm it after checking the hospital's UPI account.
  const r = PAY.claim(String(req.body.token || ""), String(req.body.ref || "")); if (r.ok) flow.logGlobal("payment_claimed", { appts: r.appts, demo: r.demo });
  if (r.ok) sendReceipts().catch(e => console.error("receipt:", e.message));   // only a demo payment is complete here; a real one waits for staff
  res.status(r.ok ? 200 : 400).json(r);
});
app.post("/api/pay/later", (req, res) => { const ok = PAY.later(String(req.body.token || "")); if (ok) flow.logGlobal("payment_choice", { choice: "hospital", by: "page" }); res.status(ok ? 200 : 400).json({ ok }); });
app.post("/api/doctor/paid", (req, res) => { const ok = PAY.markPaid(String(req.body.id || "")); if (ok) flow.logGlobal("payment_confirmed", { appt: req.body.id, by: req.staff }); res.json({ ok }); if (ok) sendReceipts().catch(e => console.error("receipt:", e.message)); });
app.get("/api/doctor/appointments", (_, res) => { const refs = PAY.refs(); res.json({ fee: FEE, appointments: upcoming_appointments().map(a => ({ ...a, ...(refs[a.id] ? { payRef: refs[a.id] } : {}), attend: AT.label(get_appointment({ id: a.id })) })) }); });
// Impact page: what JanMitra did, counted from the database (no personal details leave the server)
app.get("/api/stats", (_, res) => {
  const now = Date.now(), day0 = new Date().setHours(0, 0, 0, 0);
  const calls = db.allCallsLite(), ids = new Set(calls.map(c => c.id));
  for (const s of Object.values(sessions)) if (!ids.has(s.id)) calls.push({ id: s.id, lang: s.lang, started: s.t0 });
  const start = Object.fromEntries(calls.map(c => [c.id, c.started]));
  const langs = {}; for (const c of calls) langs[c.lang || "none"] = (langs[c.lang || "none"] || 0) + 1;
  const sec = h => h.alertSec ?? (start[h.call] ? Math.round((Date.parse(h.ts) - start[h.call]) / 100) / 10 : null);
  const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : null;
  const hi = handoffs.filter(h => h.urgency === "HIGH"), alerts = handoffs.map(sec).filter(x => x != null && x >= 0);
  const took = handoffs.filter(h => h.acceptedAt || h.handledAt).map(h => (Date.parse(h.acceptedAt || h.handledAt) - Date.parse(h.ts)) / 1000);
  res.json({ now, calls: calls.length, callsToday: calls.filter(c => c.started >= day0).length, langs,
    escalations: handoffs.length, emergencies: hi.length, handled: handoffs.filter(h => h.handled).length,
    avgAlertSec: avg(alerts), fastestAlertSec: alerts.length ? Math.min(...alerts) : null, avgDetectMs: avg(handoffs.map(h => h.detectMs).filter(x => x != null)),
    avgTakeoverSec: avg(took), families: handoffs.filter(h => h.family && !/failed/.test(h.family)).length, located: hi.filter(h => h.loc).length,
    bookings: booking_stats(), sms: db.messageCount(),
    recent: [...handoffs].reverse().slice(0, 8).map(h => ({ urgency: h.urgency, reason: String(h.reason).slice(0, 90), lang: h.lang, ts: h.ts, alertSec: sec(h), handled: !!h.handled, family: !!(h.family && !/failed/.test(h.family)), located: !!h.loc })) });
});   // doctor's page: complaint in English, whatever language the patient spoke
const staffAct = (kind) => (req, res) => {          // Accept / Resolved from the supervisor page. Only one person can accept.
  const h = handoffs.find(x => x.id === req.body.id); if (!h) return res.status(404).json({ ok: false, reason: "not found" });
  const r = (kind === "accept" ? esc.accept : esc.resolve)(h, req.staff || req.body.by || "Supervisor");
  if (r.ok) { db.saveEscalation(h); flow.logGlobal(kind === "accept" ? "staff_accepted" : "staff_resolved", { handoff: h.id, by: h.acceptedBy, sec: h.acceptSec }); }
  res.json(r);
};
app.post("/api/supervisor/accept", staffAct("accept"));
app.post("/api/supervisor/resolve", staffAct("resolve"));
app.post("/api/supervisor/handled", staffAct("resolve"));            // old button name
app.get("/api/escalation/:id", (req, res) => {        // staff accept page, opened from the alert SMS (the key is per contact)
  const h = handoffs.find(x => x.id === req.params.id), who = h && esc.keyOwner(h, String(req.query.k || ""), esc.contacts());
  if (!who) return res.status(404).json({ error: "This link is not valid." });
  res.json({ who, card: esc.card(h), status: esc.status(h), callback: h.callback, track: h.urgency === "HIGH" ? trackLink(h) : null });
});
app.post("/api/escalation/accept", (req, res) => {
  const h0 = handoffs.find(x => x.id === req.body.id), h = h0 && Date.now() - Date.parse(h0.ts) < 24 * 36e5 ? h0 : null, who = h && esc.keyOwner(h, String(req.body.k || ""), esc.contacts());
  if (!who) return res.status(404).json({ ok: false, reason: "This link is not valid." });
  const r = esc.accept(h, who); if (r.ok) { db.saveEscalation(h); flow.logGlobal("staff_accepted", { handoff: h.id, by: who, sec: h.acceptSec }); }
  res.json({ ...r, callback: r.ok ? h.callback : undefined });
});
 
app.listen(process.env.PORT || 3000, () => {
  console.log("Janmitra Health server (v4: database) running at http://localhost:" + (process.env.PORT || 3000));
  { const p = process.env.SMS_PROVIDER || "console"; console.log(p === "console" ? "SMS: OFF. Messages are only shown here (SMS_PROVIDER=console)." : `SMS: ON with ${p}${smsLeft(p) === Infinity ? "" : `, about ${smsLeft(p)} left this month`}.`); }
  (async () => { const t = Date.now(); for (const l of ["en-IN", "kn-IN", "hi-IN"]) await warm(l); console.log(`Voice prompts ready for English, Kannada, Hindi (${((Date.now() - t) / 1000).toFixed(1)}s)`); })();   // the first call is fast too
})
  .on("error", e => { console.error(e.code === "EADDRINUSE" ? "PORT 3000 IS ALREADY IN USE: an old server is still running. Close it (Ctrl+C in its terminal, or run: taskkill /F /IM node.exe), then start again." : e); process.exit(1); });
// startup connectivity check so network problems are obvious
(async () => { const t = Date.now(); try { await fetch("https://api.sarvam.ai", { signal: AbortSignal.timeout(15000) }); console.log(`Sarvam reachable (${Date.now() - t}ms)`); }
  catch (e) { console.log("Cannot reach api.sarvam.ai:", e.cause?.code || e.message, "- check Wi-Fi, VPN or proxy, or try a phone hotspot"); } })();
 
