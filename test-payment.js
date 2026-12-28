// Run: npm.cmd test -> payment option checks. In-memory database, no real SMS, no real money. The last checks start the real server with a fake Sarvam.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.DB_FILE = ":memory:"; process.env.UPI_ID = "hospital@testbank"; process.env.UPI_NAME = "JanMitra Test"; process.env.PAYMENT_DEMO = "";
const H = await import("./hospital.js"), flow = await import("./flow.js"), PAY = await import("./pay.js"), { db } = await import("./db.js");
const print = console.log; console.log = (...a) => String(a[0]).startsWith("AUDIT") || print(...a);

let n = 0; const id = async x => x;
const talk = (s, ...xs) => xs.map(x => flow.handle(s, x)).at(-1);
const booked = () => { db.exec("DELETE FROM appointments; DELETE FROM payments"); const s = flow.newSession("+9198000001" + String(10 + n++)); s.lang = "en-IN"; flow.greet(s, ""); talk(s, "Ramesh", "new patient", "no", "book an appointment", "skin rash on my arm", "next saturday", "first", "yes"); return s; };
const asked = () => { const s = booked(), r = talk(s, "no thank you"); if (s.step !== "payAsk") throw new Error("not asked: " + s.step + " / " + r); return s; };
const pay = s => H.get_appointment({ id: s.p.booked[0] }).pay;
const choose = x => { const s = asked(), r = talk(s, x); return { s, r, pay: pay(s) }; };
const now = x => { const c = choose(x); return c.s.done && !!c.s.payNeeded && c.pay === "link_sent" && /SMS/.test(c.r); };
const hosp = x => { const c = choose(x); return c.s.done && !c.s.payNeeded && c.pay === "hospital" && /Goodbye/.test(c.r); };
const bad = (list, f) => { const b = list.filter(x => !f(x)); if (b.length) console.log("   wrong for:", b); return !b.length; };

const T = [
  ["after a booking, the end of the call asks: pay now or at the hospital, with the real fee", () => { const s = booked(), r = talk(s, "no thank you"); return s.step === "payAsk" && !s.done && r.includes(H.FEE + " rupees") && /press 1/.test(r) && /press 2 to pay at the hospital/.test(r); }],
  ["'bye' after a booking also asks once", () => { const s = booked(); talk(s, "bye"); return s.step === "payAsk" && !s.done; }],
  ["pay now, in many wordings", () => bad(["yes", "1", "one", "yes please", "pay now", "UPI", "online", "send me the link", "google pay", "I will pay"], now)],
  ["pay at the hospital, in many wordings", () => bad(["no", "2", "two", "I will pay at the hospital", "later", "cash", "I don't know how to use UPI", "I cannot pay online", "not now", "at the counter", "bye", "yes at the hospital", "I will pay online at the hospital counter"], hosp)],
  ["Ayushman or BPL card: told it is free, no payment SMS", () => { const c = choose("I have an Ayushman card"); return /free/.test(c.r) && c.s.done && !c.s.payNeeded; }],
  ["unclear or silent: asked once more, then pay at the hospital; staff are not alerted", () => { const s = asked(), a = talk(s, "hmm mango"), b = flow.payUnclear(s); return /did not catch/.test(a) && /hospital counter/.test(b) && s.done && s.state !== "ESCALATED" && pay(s) === "hospital"; }],
  ["safety still comes first at the payment question", () => { const s = asked(); talk(s, "my father has chest pain and cannot breathe"); return s.state === "ESCALATED" && !s.payNeeded; }],
  ["no booking in this call: the question is not asked", () => { const s = flow.newSession("+919800000199"); s.lang = "en-IN"; flow.greet(s, ""); talk(s, "Ramesh", "new patient", "no", "how much is the fee", "no thank you"); return s.done && !s.payAsked; }],
  ["cancelled in the same call: the question is not asked", () => { const s = booked(); H.cancel_appointment({ id: s.p.booked[0] }); talk(s, "no thank you"); return s.done && !s.payAsked; }],
  ["no UPI ID or a wrong one: the call ends as before", () => { const old = process.env.UPI_ID, r = ["", "not a upi id"].map(u => { process.env.UPI_ID = u; const s = booked(); talk(s, "no thank you"); return s.done && !s.payAsked; }); process.env.UPI_ID = old; return r.every(Boolean); }],
  ["the caller can still cancel the appointment at the payment question", () => { const s = asked(); s.verified = true; const r = talk(s, "cancel my appointment"); return !s.done && s.step !== "payAsk" && /cancel/i.test(r); }],
  ["the SMS has the amount, the UPI ID, *99# for keypad phones and the PIN warning; no localhost link", async () => { const { s } = choose("yes"), b = await PAY.smsBody(s.payNeeded, null, id); return b.includes(H.FEE + " rupees") && b.includes("hospital@testbank") && b.includes("*99#") && /Never share your UPI PIN/.test(b) && !/localhost|http/.test(b) && !b.includes("123PAY"); }],
  ["the UPI link has the right payee and amount; the page shows no name or phone number", () => { const { s } = choose("yes"), v = PAY.view(s.payNeeded), q = new URLSearchParams(v.upi.split("?")[1]); return v.state === "open" && q.get("pa") === "hospital@testbank" && q.get("am") === H.FEE + ".00" && q.get("cu") === "INR" && !/Ramesh|98000001/.test(JSON.stringify(v)); }],
  ["'I have paid' is only a claim until staff mark it paid", () => { const { s } = choose("yes"), tk = s.payNeeded, c = PAY.claim(tk, "123456789012"), a = pay(s), again = PAY.claim(tk, "1").ok, m = PAY.markPaid(s.p.booked[0]); return c.ok && a === "claimed" && !again && m && pay(s) === "paid" && PAY.view(tk).state === "paid"; }],
  ["a cancelled appointment cannot be paid, and a wrong link shows nothing", () => { const { s } = choose("yes"), tk = s.payNeeded; H.cancel_appointment({ id: s.p.booked[0] }); const v = PAY.view(tk); return v.state === "closed" && !v.upi && !PAY.claim(tk, "").ok && !PAY.markPaid(s.p.booked[0]) && PAY.view("nope") === null; }],
  ["demo mode: marked as a demo, no UPI ID or link anywhere", async () => { process.env.PAYMENT_DEMO = "1"; const { s } = choose("yes"), v = PAY.view(s.payNeeded), b = await PAY.smsBody(s.payNeeded, null, id); PAY.claim(s.payNeeded, ""); process.env.PAYMENT_DEMO = ""; return v.demo && !v.upi && !v.upiId && /^DEMO, no real money/.test(b) && !/hospital@testbank/.test(b) && pay(s) === "demo_paid"; }],
  ["receipt: only after staff confirm, one number, sent once, even if the bill was sent twice", async () => { PAY.newReceipts(); const { s } = choose("yes"), a = s.payNeeded, b = PAY.request(s.p.booked, s.phone, "en-IN"); PAY.claim(a, "123456789012");
    const early = PAY.newReceipts().length, none = PAY.view(a).receipt; PAY.markPaid(s.p.booked[0]); const r = PAY.newReceipts(), va = PAY.view(a), vb = PAY.view(b), sms = await PAY.receiptSms(a, id);
    return early === 0 && !none && r.length === 1 && /^JM-\d{8}-[0-9A-F]{6}$/.test(va.receipt) && va.receipt === vb.receipt && va.paidAt > 0 && PAY.newReceipts().length === 0 && sms.includes(va.receipt) && !/DEMO/.test(sms); }],
  ["the page can choose 'at the hospital' and still pay later; staff see the UPI reference", () => { const { s } = choose("yes"), tk = s.payNeeded, a = s.p.booked[0], ok = PAY.later(tk), v = PAY.view(tk); PAY.claim(tk, "412345678901"); return ok && v.state === "open" && v.later && pay(s) === "claimed" && PAY.refs()[a] === "412345678901" && !PAY.later(tk); }],
];

// ---------- the real server ----------
const fake = createServer((req, res) => { let body = ""; req.on("data", d => body += d); req.on("end", () => { res.setHeader("Content-Type", "application/json");
  if (req.url === "/translate") return res.end(JSON.stringify({ translated_text: JSON.parse(body).input }));
  if (req.url === "/text-to-speech") return res.end(JSON.stringify({ audios: ["UklGRg=="] })); res.statusCode = 404; res.end("{}"); }); }).listen(0);
await new Promise(r => fake.on("listening", r));
const PORT = 4000 + Math.floor(Math.random() * 900), B = `http://localhost:${PORT}`, cache = mkdtempSync(join(tmpdir(), "jm-cache-"));
const srv = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(PORT), HIDE_LATER: "", AMBULANCE_DEMO: "", STAFF_PASSWORD: "pw", SARVAM_API_KEY: "fake", LLM_UNDERSTANDING: "off", SARVAM_API_URL: `http://localhost:${fake.address().port}`, CACHE_DIR: cache,
  SMS_PROVIDER: "console", STAFF_CONTACTS: "", STAFF_PHONE: "", PUBLIC_URL: "https://demo.example", TWILIO_SID: "" }, stdio: ["ignore", "pipe", "pipe"] });
let log = "", cookie = ""; srv.stdout.on("data", d => log += d); srv.stderr.on("data", d => log += d);
for (let i = 0; i < 80; i++) { try { await fetch(B); break; } catch { await new Promise(r => setTimeout(r, 150)); } }
const post = async (u, b) => { const r = await fetch(B + u, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(b) }); return { status: r.status, cookie: r.headers.get("set-cookie"), ...(await r.json().catch(() => ({}))) }; };
const web = async (...last) => { const { sid } = await post("/api/start", { phone: "98111122" + String(10 + n++) }); let r; for (const x of ["2", "English", "Ramesh", "new patient", "no", "book an appointment", "skin rash", "next saturday", "first", "yes", "no thank you", ...last]) r = await post("/api/turn", { sid, ...(x === null ? { silent: true } : { text: x }) }); return r; };
let token, appt;
T.push(
  ["server: 'pay now' sends one SMS with the pay page link, and the page opens", async () => {
    const q = await web(); const r = await web("1"); await new Promise(z => setTimeout(z, 400));
    const links = [...log.matchAll(/https:\/\/demo\.example\/pay\.html\?t=([0-9a-f]{32})/g)]; token = links[0]?.[1]; if (!token) return false;
    const v = await (await fetch(B + "/api/pay/" + token)).json(); appt = v.appts[0].id;
    return q.keys === true && !q.done && r.done && !r.keys && links.length === 1 && v.state === "open" && v.ui.pay === "Pay with UPI app" && (await fetch(B + "/pay.html")).status === 200; }],
  ["server: silence twice at the question ends the call politely, without a staff alert", async () => { const r = await web(null, null); return r.done && /hospital counter/.test(r.text || r.clips.map(c => c.text).join(" ")) && !/collapse/.test(log); }],
  ["server: only logged-in staff can mark a payment as paid", async () => {
    const c = await post("/api/pay/claim", { token, ref: "9876" }), no = await post("/api/doctor/paid", { id: appt });
    cookie = (await post("/api/login", { name: "Asha", password: "pw" })).cookie?.split(";")[0] || ""; const yes = await post("/api/doctor/paid", { id: appt });
    const list = await (await fetch(B + "/api/doctor/appointments", { headers: { Cookie: cookie } })).json();
    return c.ok && no.status === 401 && yes.ok && list.appointments.find(a => a.id === appt).pay === "paid" && list.appointments.find(a => a.id === appt).payRef === "9876" && list.fee === H.FEE; }],
  ["server: the receipt SMS goes out once staff mark it paid, and the open page shows the receipt", async () => {
    await new Promise(z => setTimeout(z, 300)); const v = await (await fetch(B + "/api/pay/" + token + "?ui=0")).json(); return v.state === "paid" && !v.ui && v.base === "https://demo.example" && log.split(v.receipt).length === 2 && /we have received your payment/.test(log); }],
);
let ok = 0; for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { console.log("   error:", e.message); } r ? ok++ : console.log("FAIL", name); }
if (ok < T.length) console.log(log.slice(-1500));
console.log(`Payment: ${ok}/${T.length} passed`);
srv.kill(); fake.close(); await new Promise(r => setTimeout(r, 200)); try { rmSync(cache, { recursive: true, force: true }); } catch {}
process.exit(ok === T.length ? 0 : 1);
