// Run: npm.cmd test -> privacy checks (Stage 5). No SMS is sent: the server sends codes; here the code is set directly.
process.env.DB_FILE = ":memory:";
const flow = await import("./flow.js"), H = await import("./hospital.js"), P = await import("./privacy.js"), FG = await import("./forget.js"), D = await import("./db.js");
const { spawn } = await import("node:child_process"), { createServer } = await import("node:http"), { rmSync } = await import("node:fs"); delete process.env.LOG_PRIVATE;
// A real server with a fake Sarvam and a fake SMS gateway (the "android" provider), so SMS is "on" and nothing leaves this computer.
const sms = []; const fake = createServer((q, r) => { let b = ""; q.on("data", d => b += d); q.on("end", () => { r.setHeader("Content-Type", "application/json");
  if (q.url.startsWith("/sms")) { sms.push(JSON.parse(b)); return r.end("{}"); }
  if (/speech/.test(q.url)) return r.end(JSON.stringify({ transcript: "my secret knee problem hurts", language_code: "en-IN" }));
  r.end(JSON.stringify(/translate/.test(q.url) ? { translated_text: JSON.parse(b).input } : { audios: ["UklGRg=="] })); }); });
await new Promise(z => fake.listen(0, z)); const F = "http://localhost:" + fake.address().port, PORT = 14000 + process.pid % 2000, B = "http://localhost:" + PORT, CACHE_DIR = "cache-test-privacy-" + process.pid; let log = "";
const srv = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), DB_FILE: ":memory:", LOG_PRIVATE: "", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off", SARVAM_API_URL: F, CACHE_DIR, HIDE_LATER: "1", AMBULANCE_DEMO: "",
  SMS_PROVIDER: "android", ANDROID_SMS_URL: F + "/sms", ANDROID_SMS_USER: "u", ANDROID_SMS_PASS: "p", STAFF_CONTACTS: "Asha:9800000001", STAFF_PHONE: "", PUBLIC_URL: "", TWILIO_SID: "", SMS_MONTHLY_LIMIT: "" } });
for (const o of [srv.stdout, srv.stderr]) o.on("data", d => log += d);
for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(z => setTimeout(z, 150)); } }
let cookie = ""; const post = async (u, b) => { const r = await fetch(B + u, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(b) }); if (u === "/api/login") cookie = (r.headers.get("set-cookie") || "").split(";")[0]; return { http: r.status, ...(await r.json()) }; };
const get = async u => { const r = await fetch(B + u, { headers: { cookie }, redirect: "manual" }); return { http: r.status, to: r.headers.get("location"), body: await r.text() }; };
const pause = ms => new Promise(z => setTimeout(z, ms));
const web = async (phone, ...say) => { const { sid } = await post("/api/start", { phone }); let r; for (const text of ["2", "English", ...say]) r = await post("/api/turn", { sid, ...(typeof text === "string" ? { text } : text) }); return { sid, r }; };
const call = () => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, "Ramesh"); flow.handle(s, "returning patient"); return s; };
const withCode = (s, code = "4821") => { s.otp = { code, exp: Date.now() + 600000, tries: 0 }; s.otpNeeded = false; return s; };
H.book_appointment({ name: "Ramesh", phone: "+919876543210", doctorId: "d5", date: H.dkey(flow.parseDate("friday")), time: 600 });
const T = [
  ["the greeting says it is an AI and that the conversation is saved", () => { const s = flow.newSession("+91"); return /AI assistant.*not a person.*conversation is saved/.test(flow.greet(s, "Hello")); }],
  ["cancel, reschedule and queue ask for an SMS code first, and show nothing yet", () => ["cancel my appointment", "reschedule my appointment", "queue status"].every(q => {
    const s = call(), r = flow.handle(s, q); return s.step === "otp" && s.otpNeeded && /sent a 4 digit code/.test(r) && !/Dr\.|appointment with/.test(r); })],
  ["the right code (said in words too) opens the bookings", () => { const s = call(); flow.handle(s, "cancel my appointment"); withCode(s);
    const r = flow.handle(s, "four eight two one"); return s.verified && /verified/.test(r) && /cancel your appointment with Dr\. Fatima Khan/.test(r); }],
  ["a wrong code is refused; three wrong codes and no bookings are shown", () => { const s = call(); flow.handle(s, "cancel my appointment"); withCode(s);
    const a = flow.handle(s, "1111"), b = flow.handle(s, "2222"), c = flow.handle(s, "3333"); return /not right/.test(a) && /not right/.test(b) && /cannot open your bookings/.test(c) && !s.verified && s.step === "intent" && !/Fatima/.test(a + b + c); }],
  ["an expired code is replaced; 'send it again' sends a new one", () => { const s = call(); flow.handle(s, "cancel my appointment"); s.otp = { code: "1234", exp: Date.now() - 1, tries: 0 }; s.otpNeeded = false;
    const r = flow.handle(s, "1234"); const t = call(); flow.handle(t, "cancel my appointment"); withCode(t); t.otpNeeded = false; const r2 = flow.handle(t, "please send the code again");
    return /expired/.test(r) && s.otpNeeded && !s.verified && /new code/.test(r2) && t.otpNeeded; }],
  ["new bookings never wait for a code", () => { const s = call(); const r = flow.handle(s, "book an appointment"); return /health problem/.test(r) && s.step !== "otp"; }],
  ["emergencies never wait for a code", () => { const s = call(); flow.handle(s, "cancel my appointment"); flow.handle(s, "my father has chest pain"); return s.state === "ESCALATED" && s.urgency === "HIGH"; }],
  ["a verified caller is not asked again in the same call", () => { const s = call(); s.verified = true; const r = flow.handle(s, "queue status"); return s.step !== "otp" && !/code/.test(r); }],
  ["the code is never written into the transcript", () => { const s = call(); flow.handle(s, "cancel my appointment"); withCode(s, "5555"); flow.handle(s, "5555"); return !JSON.stringify(s.transcript).includes("5555") || s.transcript.filter(x => x.who === "ai").every(x => !x.text.includes("5555")); }],
  ["terminal helpers hide numbers and words, and keep what is needed", () => P.maskPhone("+919876543210") === "******3210" && P.hideWords("my chest hurts") === "(hidden, 3 words)" && P.hideQuotes('Chest pain: "my chest hurts"') === "Chest pain"
    && P.hideNumbers("400: number +919876543210 is wrong, code 1234") === "400: number ******3210 is wrong, code 1234" && P.auditLine("tool:book_appointment", { args: { name: "Ramesh", phone: "+919876543210", doctorId: "d5", time: 600 }, ok: true }) === '{"ok":true,"doctorId":"d5","time":600}'
    && P.auditLine("complaint", { said: "knee pain" }) === "{}" && P.auditLine("state", { from: "INTENT", to: "BOOKING" }) === '{"from":"INTENT","to":"BOOKING"}'],
  ["with SMS on, the terminal never shows a number, a name or what was said", async () => { const c = await web("9811112222", "Zubeida", "new patient", { audio: "AAAA", mime: "audio/webm" }, "my father has crushing chest pain"); await post("/api/end", { sid: c.sid }); await pause(500);
    return sms.length >= 2 && /SMS sent to \*{6}2222/.test(log) && /heard: \(hidden, 5 words\)/.test(log) && /STAFF ALERT HIGH: \w+/.test(log) && !/9811112222|9800000001|Zubeida|secret|crushing/i.test(log); }],
  ["staff page: no full phone and no secret link key; the link works only after login and is logged", async () => {
    const out = await get("/api/supervisor/state"); await post("/api/login", { name: "Asha", password: "pw" }); const { body } = await get("/api/supervisor/state"), d = JSON.parse(body), e = d.escalations[0];
    const t = await get("/api/supervisor/track?id=" + e.id), key = /&t=([0-9a-f]{24})$/.exec(t.to)?.[1], keep = cookie; cookie = ""; const no = await get("/api/supervisor/track?id=" + e.id); cookie = keep;
    const after = JSON.parse((await get("/api/supervisor/state")).body); return out.http === 401 && e.name === "Zubeida" && e.card.caller === "phone ending 2222" && !/9811112222|9800000001/.test(body) && !("token" in e) && !("callback" in e) && !!key && !body.includes(key) && no.http === 401
      && after.audit.some(a => a.type === "staff_opened_location" && a.detail.by === "Asha"); }],
  ["old call text, names and numbers are deleted after 30 days; newer calls, appointments and the counts stay", () => {
    const old = Date.now() - 31 * 864e5, iso = new Date(old).toISOString(), mk = (id, last) => D.saveCall({ id, phone: "+919000000001", lang: "en-IN", state: "ENDED", t0: last, last, p: { name: "Oldname", notes: ["n"] }, transcript: [{ who: "caller", text: "my private words" }] });
    mk("c-old", old); mk("c-new", Date.now()); const h = { id: "H-old", ts: iso, name: "Oldname", reason: 'Chest pain: "private words"', transcript: [{ text: "private words" }], callback: "+919000000001", loc: { lat: 1 }, handled: true, alertSec: 4, urgency: "HIGH" }; D.saveEscalation(h);
    D.db.prepare("INSERT INTO messages (ts,provider,to_phone,body,status,detail) VALUES (?,?,?,?,?,?)").run(iso, "x", "+919000000001", "Hi Oldname", "sent", ""); D.addAudit({ ts: iso, call: "c-old", name: "Oldname", type: "complaint", detail: { said: "private" } });
    const n = D.allCallsLite().length, r = FG.purgeOld(), again = FG.purgeOld(), row = id => D.db.prepare("SELECT * FROM calls WHERE id=?").get(id), a = D.allEscalations().find(x => x.id === "H-old");
    return r.calls === 1 && r.messages === 1 && r.alerts === 1 && r.log === 1 && again.calls + again.messages + again.alerts + again.log === 0 && row("c-old").transcript === "[]" && row("c-old").phone === "0001" && /private words/.test(row("c-new").transcript) && D.allCallsLite().length === n
      && a.alertSec === 4 && a.reason === "Chest pain" && !/Oldname|private|0000001|loc/.test(JSON.stringify(a)) && H.find_appointments({ phone: "+919876543210" }).appts.length === 1; }],
  ["KEEP_CALL_DAYS: 0 turns it off, a wrong value means 30", () => { const set = v => { process.env.KEEP_CALL_DAYS = v; return FG.keepDays(); }, r = [set("0"), set("7"), set("abc"), set("-5"), set("")]; delete process.env.KEEP_CALL_DAYS; return r.join() === "0,7,30,30,30"; }],
  ["'delete my data' needs the code and a clear yes; 'no' keeps everything; it is not confused with cancelling", () => {
    const s = call(), a = flow.handle(s, "please delete my data"), had = s.step === "otp" && /4 digit code/.test(a); withCode(s); const q = flow.handle(s, "4821"), u = flow.handle(s, "hmm"), n = flow.handle(s, "no"), kept = H.find_appointments({ phone: s.phone }).appts.length === 1;
    const t = call(); t.verified = true; flow.handle(t, "delete my appointment"); const c = t.step === "cancelConfirm"; return had && /upcoming appointment will also be cancelled.*Should I delete/.test(q) && /yes to delete/.test(u) && /nothing was deleted/.test(n) && kept && c; }],
  ["an emergency said at the delete question still comes first", () => { const s = call(); s.verified = true; flow.handle(s, "delete my data"); flow.handle(s, "my chest is hurting and I cannot breathe"); return s.state === "ESCALATED" && s.urgency === "HIGH" && !s.forgot; }],
  ["after a yes nothing about this person is left: calls, bookings, messages, log and staff page; other patients stay", async () => {
    const keepMe = await web("9833334444", "Lakshmi", "returning patient", "book Dr. Anita Rao on friday at 11 am for fever", "yes"); await post("/api/end", { sid: keepMe.sid });
    const c = await web("9877778888", "Qadirbhai", "returning patient", "book Dr. Anita Rao on friday at 12 pm for skin rash", "yes"); await post("/api/end", { sid: c.sid }); await pause(400);
    const before = (await get("/api/supervisor/state")).body.includes("Qadirbhai"), d = await web("9877778888", "Qadirbhai", "returning patient", "delete all my data"); await pause(300);
    const code = /code: (\d{4})/.exec(sms.at(-1).message)?.[1], q = await post("/api/turn", { sid: d.sid, text: code }), sent = sms.length, y = await post("/api/turn", { sid: d.sid, text: "1" }); await pause(400); await post("/api/end", { sid: d.sid });
    const state = (await get("/api/supervisor/state")).body, doc = (await get("/api/doctor/appointments")).body, again = await web("9833335555", "Newton", "returning patient", "book Dr. Anita Rao on friday at 12 pm for cold");
    return before && /cannot be undone/.test(q.text) && q.keys && /Your data is deleted, and your upcoming/.test(y.text) && y.done && sms.length === sent && !/Qadirbhai|7778888|…8888|skin rash/i.test(state + doc) && /Lakshmi/.test(state) && /"data_deleted"/.test(state) && /12 PM/.test(again.r.text) && !/taken|not free/.test(again.r.text); }],
  ["the staff dashboard shows a booking at once, keeps cancelled ones, needs a login and never has a full number", async () => {
    const c = await web("9844443333", "Harini", "returning patient", "book Dr. Anita Rao on saturday at 11 am for headache", "yes"), one = async () => JSON.parse((await get("/api/supervisor/bookings")).body).bookings.find(b => b.name === "Harini"), a = await one(), raw = (await get("/api/supervisor/bookings")).body;
    const keep = cookie; cookie = ""; const no = (await get("/api/supervisor/bookings")).http; cookie = keep; await post("/api/turn", { sid: c.sid, text: "cancel my appointment" }); await pause(300); const code = /code: (\d{4})/.exec(sms.at(-1).message)?.[1]; await post("/api/turn", { sid: c.sid, text: code }); await post("/api/turn", { sid: c.sid, text: "yes" }); const z = await one();
    return a?.status === "booked" && a.doctor === "Dr. Anita Rao" && a.time === "11 AM" && /headache/i.test(a.complaint) && a.phone === "3333" && a.created > Date.now() - 60000 && no === 401 && z.status === "cancelled" && !/\d{10,}/.test(raw.replace(/"(created|now)":\d+/g, "")); }],
  ["an open emergency is not deleted under the staff: it goes after they close it", () => {
    const h = { id: "H-open", ts: new Date().toISOString(), name: "Openname", reason: "Chest pain", callback: "+919111111111", handled: false, urgency: "HIGH" }; D.saveEscalation(h); const r = FG.forgetPhone("+919111111111"), get = () => D.allEscalations().find(x => x.id === "H-open"), a = get();
    D.saveEscalation({ ...a, handled: true }); FG.purgeOld(); const b = get(); return r.open === 1 && a.callback === "+919111111111" && a.eraseWhenClosed && b.erased && !/Openname|1111111111/.test(JSON.stringify(b)); }],
];
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = await fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => console.log(x)); console.log(`Privacy checks: ${pass}/${T.length}`); srv.kill(); fake.close(); await pause(200); try { rmSync(CACHE_DIR, { recursive: true, force: true }); } catch {} process.exit(pass === T.length ? 0 : 1);
