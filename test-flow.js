// Run:  npm.cmd test      -> checks that an emergency gets through at every step of the call, and that normal requests do not alarm staff
process.env.DB_FILE = ":memory:";                      // throwaway database: tests never touch janmitra.db
const flow = await import("./flow.js");
flow.setAuditSink(null); console.log = () => {};       // keep the output to the results
const call = (lang = "en-IN") => { const s = flow.newSession("+919876543210"); s.id = "test"; s.lang = lang; flow.greet(s, "Hello"); return s; };
const midCall = () => { const s = call(); flow.handle(s, "Ramesh"); return s; };   // past the name question, in the middle of the call
const ready = () => { const s = midCall(); flow.handle(s, "new patient"); return s; };   // identified, at "How can I help you?"
const H = await import("./hospital.js");
const T = [
  ["main menu: 'severe pain' goes to staff (MEDIUM)", () => { const s = flow.newSession("+91"); flow.menuEmergency(s, ["i have severe pain in my stomach"]); return s.state === "ESCALATED" && s.urgency === "MEDIUM"; }],
  ["main menu: 'chest pain' goes to staff (HIGH)", () => { const s = flow.newSession("+91"); flow.menuEmergency(s, ["my father has chest pain"]); return s.urgency === "HIGH"; }],
  ["mid-call: 'send an ambulance' goes to staff", () => { const s = midCall(); flow.handle(s, "please send an ambulance"); return s.state === "ESCALATED" && s.urgency === "HIGH"; }],
  ["mid-call: 'bachao' goes to staff", () => { const s = midCall(); flow.handle(s, "bachao"); return s.state === "ESCALATED"; }],
  ["mid-call: 'ತುರ್ತು' (Kannada: emergency) goes to staff", () => { const s = midCall(); flow.handle(s, "hmm", "ತುರ್ತು"); return s.state === "ESCALATED"; }],
  ["mid-call: chest pain while giving a name goes to staff", () => { const s = call(); flow.handle(s, "I have chest pain"); return s.state === "ESCALATED"; }],
  ["mid-call: # / Emergency button goes to staff", () => { const s = midCall(); flow.emergencyKey(s, "button"); return s.state === "ESCALATED" && /during the call/.test(s.reason); }],
  ["silence: no answer goes to staff", () => { const s = midCall(); flow.noResponse(s, "HIGH", "silent"); return s.state === "ESCALATED"; }],
  ["emergency: AI asks where the caller is", () => { const s = midCall(); return /landmark/.test(flow.handle(s, "I have chest pain")); }],
  ["emergency: the caller's next words are kept as the landmark", () => { const s = midCall(); flow.handle(s, "send an ambulance"); flow.handle(s, "near the Majestic bus stand"); return s.landmark === "near the Majestic bus stand"; }],
  ["asking for a human (not an emergency) does not ask for location", () => { const s = midCall(); return !/landmark/.test(flow.handle(s, "I want to talk to a human")); }],
  ["booking: asks the health problem first", () => { const s = ready(); return /health problem/.test(flow.handle(s, "I want to book an appointment")); }],
  ["booking: 'knee pain' goes to Orthopedics", () => { const s = ready(); flow.handle(s, "book an appointment"); const r = flow.handle(s, "I have knee pain for two weeks"); return /Orthopedics/.test(r) && s.b.doctor?.dept === "Orthopedics"; }],
  ["booking: a child's fever goes to Pediatrics", () => { const s = ready(); flow.handle(s, "book an appointment"); return /Pediatrics/.test(flow.handle(s, "my child has fever")); }],
  ["booking: a named department still wins", () => { const s = ready(); flow.handle(s, "book a cardiology appointment"); flow.handle(s, "fever"); return s.b.doctor?.dept === "Cardiology"; }],
  ["booking: unknown problem asks for the department", () => { const s = ready(); flow.handle(s, "book an appointment"); return /Which department/.test(flow.handle(s, "I don't know")); }],
  ["booking: describing symptoms is not refused as medical advice", () => { const s = ready(); flow.handle(s, "book an appointment"); return !/cannot give medical advice/.test(flow.handle(s, "I have a skin rash, what disease do I have")); }],
  ["booking: complaint saved with the appointment, in English", () => { const s = ready(); flow.handle(s, "book an appointment"); flow.handle(s, "skin rash on my arm"); flow.handle(s, "next saturday"); flow.handle(s, s.b.slots ? "first" : "x");
    flow.handle(s, "yes"); const a = s.p.requests.find(x => /Booked/.test(x)); return !!a && /Skin rash on my arm/.test(JSON.stringify(H.upcoming_appointments())); }],
  ["no false alarm: 'can you help me book an appointment'", () => { const s = midCall(); flow.handle(s, "new patient"); flow.handle(s, "can you help me book an appointment"); return s.state !== "ESCALATED"; }],
  ["no false alarm: 'I need an urgent appointment'", () => { const s = midCall(); flow.handle(s, "new patient"); flow.handle(s, "I need an urgent appointment"); return s.state !== "ESCALATED"; }],
];
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => process.stdout.write(x + "\n"));
process.stdout.write(`Emergency-at-any-moment checks: ${pass}/${T.length}\n`);
process.exit(pass === T.length ? 0 : 1);
