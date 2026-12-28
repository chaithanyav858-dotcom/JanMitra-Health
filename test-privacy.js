// Run: npm.cmd test -> privacy checks (Stage 5). No SMS is sent: the server sends codes; here the code is set directly.
process.env.DB_FILE = ":memory:";
const flow = await import("./flow.js"), H = await import("./hospital.js");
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
];
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = await fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => console.log(x)); console.log(`Privacy checks: ${pass}/${T.length}`); process.exit(pass === T.length ? 0 : 1);
