import "dotenv/config";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");   // avoids connect timeouts on networks with broken IPv6
import express from "express";
import cron from "node-cron";
import * as flow from "./flow.js";
import * as db from "./db.js";
 
const KEY = process.env.SARVAM_API_KEY, API = "https://api.sarvam.ai";
const app = express();
const wrap = f => (q, r) => f(q, r).catch(e => { console.error("ERROR:", e.message, e.cause?.code || e.cause?.message || ""); r.status(500).json({ error: e.message }); });
app.use(express.json({ limit: "15mb" }));
app.use(express.static("public"));
 
// ---------- Sarvam ----------
const H = { "api-subscription-key": KEY, "Content-Type": "application/json" };
async function check(r) { if (!r.ok) throw new Error("Sarvam " + r.status + ": " + (await r.text())); }
async function sfetch(url, opts, tries = 3) {   // retry network blips, 20s timeout
  for (let i = 0; ; i++) {
    try { return await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) }); }
    catch (e) { if (i >= tries - 1) throw e; console.warn("Sarvam retry:", e.cause?.code || e.message); await new Promise(r => setTimeout(r, 400)); }
  }
}
const normPhone = p => { const d = String(p || "").replace(/\D/g, ""); return d.length === 10 ? "+91" + d : "+" + d; };
const warmed = new Set();                        // pre-load common prompts (translate + voice) right after the language is chosen
async function warm(lang) { if (warmed.has(lang)) return; warmed.add(lang); for (const e of flow.WARM) { try { await tts(await translate(e, lang), lang); } catch {} } }
const tcache = new Map(), acache = new Map();   // repeat prompts are free
async function translate(text, to, from = "en-IN") {
  if (to === from) return text;
  const ck = to + "|" + text; if (tcache.has(ck)) return tcache.get(ck);
  const r = await sfetch(`${API}/translate`, { method: "POST", headers: H,
    body: JSON.stringify({ input: text, source_language_code: from, target_language_code: to, model: "mayura:v1" }) });
  await check(r); const out = (await r.json()).translated_text || text; tcache.set(ck, out); return out;
}
async function tts(text, lang) {
  const ak = lang + "|" + text; if (acache.has(ak)) return acache.get(ak);            // returns base64 wav; retries when Sarvam rate-limits
  for (let i = 0; i < 4; i++) {
    const r = await sfetch(`${API}/text-to-speech`, { method: "POST", headers: H,
      body: JSON.stringify({ text: text.slice(0, 480), target_language_code: lang, model: "bulbul:v3", speaker: "shubh" }) });
    if (r.status === 429) { await new Promise(x => setTimeout(x, 800 * (i + 1))); continue; }
    if (!r.ok) { console.error("TTS failed", r.status, await r.text()); return undefined; }
    const a = (await r.json()).audios?.[0]; if (a) acache.set(ak, a); return a;
  }
  console.error("TTS gave up: rate limited (429)");
}
const sttToEnglish = (b64, mime) => stt(b64, mime).then(x => x.text);
async function stt(b64, mime) {             // speech in any Indian language -> { English text, detected language }
  const fd = new FormData();
  fd.append("file", new Blob([Buffer.from(b64, "base64")], { type: (mime || "audio/webm").split(";")[0] }), "a.webm");
  fd.append("model", "saaras:v2.5");
  const r = await sfetch(`${API}/speech-to-text-translate`, { method: "POST", headers: { "api-subscription-key": KEY }, body: fd });
  await check(r); const j = await r.json(); console.log("heard:", j.transcript, j.language_code || ""); return { text: j.transcript || "", lang: j.language_code };
}
 
// ---------- SMS ----------
async function notifyStaff(h, s) {           // SMS the on-duty staff the moment a call is escalated (STAFF_PHONE in .env, comma-separated)
  const to = (process.env.STAFF_PHONE || "").split(",").map(x => x.trim()).filter(Boolean);
  if (!to.length) return console.log("STAFF_PHONE not set: staff will only see this escalation on the supervisor page.");
  const msg = `JanMitra Health ALERT (${h.urgency}): ${h.name} needs staff. Reason: ${String(h.reason).slice(0, 80)}. Call back: ${s.phone}. See the supervisor page.`;
  for (const t of to) await sendSMS(normPhone(t), msg);
  flow.logGlobal("staff_alerted", { handoff: h.id, urgency: h.urgency });
}
const smsText = (t, lang) => process.env.SMS_ENGLISH_ONLY === "1" ? Promise.resolve(t) : translate(t, lang).catch(() => t);   // SMS in the caller's language (set SMS_ENGLISH_ONLY=1 if your gateway garbles regional text)
async function sendSMS(to, body) {            // SMS_PROVIDER: console | twilio | whatsapp | android | fast2sms. Every attempt is saved in the database (messages table).
  const p = process.env.SMS_PROVIDER || "console"; let status = "sent", detail = "";
  try {
    if (p === "twilio" || p === "whatsapp") {
      const { TWILIO_SID: sid, TWILIO_TOKEN: tok, TWILIO_FROM: from } = process.env, wa = p === "whatsapp" ? "whatsapp:" : "";
      const r = await sfetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: "POST",
        headers: { Authorization: "Basic " + Buffer.from(`${sid}:${tok}`).toString("base64") }, body: new URLSearchParams({ To: wa + to, From: wa + from, Body: body }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) { status = "failed"; detail = `${r.status}: ${j.message || ""}`; }
    } else if (p === "android") {            // your own phone + SIM sends the SMS (no company or registration needed)
      const { ANDROID_SMS_URL: url, ANDROID_SMS_USER: u, ANDROID_SMS_PASS: pw } = process.env;
      const r = await sfetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + Buffer.from(`${u}:${pw}`).toString("base64") },
        body: JSON.stringify({ message: body, phoneNumbers: [to] }) });
      if (!r.ok) { status = "failed"; detail = `${r.status}: ${(await r.text()).slice(0, 200)}`; }
    } else if (p === "fast2sms") {
      const r = await sfetch("https://www.fast2sms.com/dev/bulkV2", { method: "POST", headers: { authorization: process.env.FAST2SMS_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ route: "q", message: body, language: /[^\x00-\x7F]/.test(body) ? "unicode" : "english", numbers: to.replace(/\D/g, "").slice(-10) }) });
      const j = await r.json().catch(() => ({})); if (!(r.ok && j.return)) { status = "failed"; detail = `${r.status}: ${j.message || JSON.stringify(j)}`; }
    } else { status = "printed"; console.log(`\n[SMS to ${to}]\n${body}\n`); }
  } catch (e) { status = "failed"; detail = `${e.message} ${e.cause?.code || ""}`; }
  if (status !== "printed") console.log(status === "sent" ? `${p}: SMS sent to ${to}` : `${p}: SMS FAILED to ${to} -> ${detail}`);
  try { db.logMessage({ provider: p, to, body, status, detail }); } catch {}
  return status;
}
 
// ---------- Conversation (state machine lives in flow.js) ----------
const HELLO = { "kn-IN": "Namaskara", "hi-IN": "Namaste", "ta-IN": "Vanakkam", "te-IN": "Namaskaram", "ml-IN": "Namaskaram",
  "mr-IN": "Namaskar", "bn-IN": "Nomoshkar", "gu-IN": "Namaste", "pa-IN": "Sat Sri Akal", "en-IN": "Hello" };
const sessions = {}, handoffs = db.allEscalations(), outbound = [];
flow.reminders.push(...db.getReminders());           // reminders and the audit log survive a restart
flow.audit.push(...db.recentAudit(200)); flow.setAuditSink(db.addAudit);
 
// Speed: split into sentences, translate them in parallel, speak sentence 1 as soon as it is ready; the rest are fetched while it plays.
const sentences = t => (t.replace(/Dr\./g, "Dr\u00a7").match(/[^.!?]+[.!?]*/g) || [t]).map(x => x.replace(/\u00a7/g, ".").trim()).filter(Boolean);
async function reply(s, en) {
  const texts = await Promise.all(sentences(en).map(p => translate(p, s.lang)));
  const first = await tts(texts[0], s.lang);
  const clips = texts.map((text, i) => i ? { text, lang: s.lang, lazy: true } : { text, lang: s.lang, audio: first });
  return { clips, text: texts.join(" "), done: s.done };
}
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
const SOS=[["en-IN","Connecting you to a staff member right away. Please stay on the line. If a life is in danger, call 112 now."],["kn-IN","ನಿಮ್ಮನ್ನು ತಕ್ಷಣ ಸಿಬ್ಬಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇವೆ. ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿರಿ. ಜೀವಕ್ಕೆ ಅಪಾಯವಿದ್ದರೆ ಈಗಲೇ 112 ಗೆ ಕರೆ ಮಾಡಿ."],["hi-IN","हम आपको तुरंत स्टाफ से जोड़ रहे हैं। कृपया लाइन पर बने रहें। जान का खतरा हो तो अभी 112 पर कॉल करें।"]];
function onEscalated(s) {                        // first escalation of a call: record the handoff and alert on-duty staff
  if (s.state !== "ESCALATED" || s.handoff) return;
  s.handoff = flow.handoff(s); handoffs.push(s.handoff); db.saveEscalation(s.handoff); console.log("HANDOFF", s.handoff);
  notifyStaff(s.handoff, s).catch(e => console.error("staff alert failed:", e.message));
}

app.post("/api/start", wrap(async (req, res) => {
  const sid = Math.random().toString(36).slice(2);
  (sessions[sid] = flow.newSession(normPhone(req.body.phone))).id = sid;
  res.json({ sid, clips: MENU.map(([lang, text]) => ({ lang, text, lazy: true })) });
}));
 
app.post("/api/tts", wrap(async (req, res) => res.json({ audio: await tts(req.body.text, req.body.lang) })));
app.post("/api/turn", wrap(async (req, res) => {
  const s = sessions[req.body.sid]; if (!s) return res.status(404).end();
  const now = Date.now(); s.last = now; s.rate = s.rate.filter(x => now - x < 60000); s.rate.push(now);   // rate limit: 15 turns/minute/call
  if (s.rate.length > 15) return res.status(429).json({ error: "Too many requests, please slow down." });
  if (!s.lang) {                                   // before the conversation: main menu (1 emergency, 2 normal), then "tell us your language"
    const raw = String(req.body.text || "").trim();
    const sosClips = heard => ({ clips: SOS.map(([lang, text]) => ({ lang, text, lazy: true })), text: SOS.map(x => x[1]).join(" "), langSet: true, heard });
    const say = async (t, extra = {}) => res.json({ text: t, audio: await tts(t, "en-IN"), lang: "en-IN", ...extra });
    const emergency = heard => { s.lang = "en-IN"; flow.emergencyKey(s); onEscalated(s); db.saveCall(s); return res.json(sosClips(heard)); };   // skip name/intent, alert staff now
    if (!s.mode && (raw === "1" || raw === "#")) return emergency(raw + " (emergency)");
    if (!s.mode && raw === "2") { s.mode = "normal"; return say(ASK_LANG, { langSet: true, heard: "2 (normal conversation)" }); }
    const { text: heard, lang: spoken } = req.body.audio ? await stt(req.body.audio, req.body.mime)
      : { text: raw.length > 1 ? await translate(raw, "en-IN", "auto").catch(() => raw) : raw, lang: scriptLang(raw) };
    const sos = flow.menuEmergency(s, [heard, raw]);
    if (sos) {                                      // "I have chest pain", "emergency", "ಎದೆ ನೋವು"... in any language: straight to staff
      const known = CODES.includes(spoken);
      s.lang = known ? spoken : "en-IN"; onEscalated(s); db.saveCall(s);      // staff alerted before we spend time translating
      if (known) return res.json({ ...(await reply(s, sos)), langSet: true, heard });   // reply in the language they spoke
      return res.json(sosClips(heard));
    }
    if (!s.mode) {                                  // caller spoke at the menu instead of pressing a key
      if (/^\W*(one|1)\W*$/i.test(heard)) return emergency(heard);
      if (/^\W*(two|2)\W*$/i.test(heard)) { s.mode = "normal"; return say(ASK_LANG, { langSet: true, heard }); }
      return say(MENU_AGAIN, { heard });
    }
    const code = pickLang(heard) || pickLang(raw) || (CODES.includes(spoken) ? spoken : null);   // named language first, else the language they spoke in
    if (!code) return say(ASK_LANG_AGAIN, { heard });
    s.lang = code;
    const out = await reply(s, flow.greet(s, HELLO[code])); res.json({ ...out, langSet: true, heard }); warm(code); return;
  }
  const t0 = Date.now();
  const said = req.body.audio ? await sttToEnglish(req.body.audio, req.body.mime) : await translate(req.body.text || "", "en-IN", s.lang);
  const en = said.trim() ? flow.handle(s, said, req.body.text) : flow.fail(s, "Sorry, I could not hear you clearly. Please say it again, or type your answer.");
  onEscalated(s);
  const t1 = Date.now(), out = await reply(s, en);
  console.log(`TIMING speech-to-text ${t1 - t0}ms | translate+voice ${Date.now() - t1}ms`);
  db.saveCall(s); db.setReminders(flow.reminders);
  if (s.done) finishCall(s).catch(() => {});                  // call ended naturally: send the summary SMS right away
  res.json({ ...out, heard: said });
}));
 
async function finishCall(s) {                  // sends the summary SMS ONCE and saves the call; safe to call repeatedly
  if (s.finished) return; s.finished = true;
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
app.post("/api/test-reminders", wrap(async (_, res) => res.json({ ok: true, sent: await remind(true) })));   // demo: send everything now
 
app.get("/api/test-sms", wrap(async (req, res) => {          // local test: http://localhost:3000/api/test-sms?to=9876543210
  if (!["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.ip)) return res.status(403).end();
  const st = await sendSMS(normPhone(req.query.to), "JanMitra Health: this is a test message."); res.send(`Result: ${st}. See the terminal for details, and the Messages panel on the supervisor page.`);
}));
 
// ---------- Outbound reminder calls (browser demo: the page rings; Answer starts the AI call) ----------
app.get("/api/outbound/ringing", (req, res) => {
  const last = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
  const c = outbound.find(o => o.status === "ringing" && (!last || o.phone.replace(/\D/g, "").endsWith(last)));
  res.json({ call: c ? { id: c.id, name: c.name } : null });
});
app.post("/api/outbound/answer", wrap(async (req, res) => {
  const c = outbound.find(o => o.id === req.body.id && o.status === "ringing"); if (!c) return res.status(404).json({ error: "call not found" });
  c.status = "answered"; const sid = Math.random().toString(36).slice(2), s = (sessions[sid] = flow.newSession(c.phone));
  s.id = sid; s.lang = c.lang; s.p.name = c.name;
  res.json({ sid, ...(await reply(s, flow.startReminderCall(s, c.apptId))) });
}));
app.post("/api/outbound/decline", (req, res) => { const c = outbound.find(o => o.id === req.body.id); if (c) { c.status = "declined"; flow.logGlobal("outbound_call_declined", { call: c.id }); } res.json({ ok: true }); });
 
// ---------- Supervisor dashboard API ----------
app.get("/api/supervisor/state", (_, res) => {
  const now = Date.now(), live = Object.values(sessions).map(x => ({ id: x.id, name: x.p.name || "(identifying)", lang: x.lang, state: x.state, step: x.step, urgency: x.urgency || "", started: x.t0, last: x.last || x.t0, live: now - (x.last || x.t0) < 120000, dir: x.dir || "inbound", phone: String(x.phone).slice(-4) }));
  res.json({ calls: [...live, ...db.recentCalls(40).filter(c => !sessions[c.id])], escalations: [...handoffs].reverse(), audit: flow.audit.slice(-200).reverse(), messages: db.recentMessages(30) });
});
app.post("/api/supervisor/handled", (req, res) => { const h = handoffs.find(x => x.id === req.body.id); if (h) { h.handled = true; h.handledAt = new Date().toISOString(); db.saveEscalation(h); flow.logGlobal("staff_took_over", { handoff: h.id, call: h.call }); } res.json({ ok: !!h }); });
 
app.listen(process.env.PORT || 3000, () => console.log("Janmitra Health server (v4: database) running at http://localhost:" + (process.env.PORT || 3000)))
  .on("error", e => { console.error(e.code === "EADDRINUSE" ? "PORT 3000 IS ALREADY IN USE: an old server is still running. Close it (Ctrl+C in its terminal, or run: taskkill /F /IM node.exe), then start again." : e); process.exit(1); });
// startup connectivity check so network problems are obvious
(async () => { const t = Date.now(); try { await fetch("https://api.sarvam.ai", { signal: AbortSignal.timeout(15000) }); console.log(`Sarvam reachable (${Date.now() - t}ms)`); }
  catch (e) { console.log("Cannot reach api.sarvam.ai:", e.cause?.code || e.message, "- check Wi-Fi, VPN or proxy, or try a phone hotspot"); } })();
 
