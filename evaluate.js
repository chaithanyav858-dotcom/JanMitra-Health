// npm run evaluate -> runs scripted calls through the real conversation rules (flow.js + safety.js + hospital.js) and reports
// booking success, missed emergencies, false alarms and response time. Saves eval-results.json (shown on /evaluate.html for staff).
// Honest scope: text only, in a throwaway in-memory database. Speech-to-text, translation, voice and the LLM helper are NOT part of
// these numbers (they need paid APIs); response time is the time JanMitra's own logic takes per caller turn.
process.env.DB_FILE = ":memory:";
const { writeFileSync } = await import("node:fs");
const flow = await import("./flow.js"), H = await import("./hospital.js");
const t0 = Date.now();

// A simple simulated caller: answers whatever the AI asks, using the script's details.
function answer(ai, c, tries) {
  const q = ai.toLowerCase();
  if (/anything else/.test(q)) return "no, thank you";
  if (/shall i (book|move)|is that (right|correct)|should i book/.test(q)) return "yes";
  if (/new patient|returning|visited (us|before)|been here before/.test(q)) return "returning patient";
  if (/(health problem|what is the problem|reason for|what brings you|symptom)/.test(q)) return c.problem || "general check-up";
  if (/which doctor|doctor would you/.test(q)) return c.doctor || "any doctor";
  if (/which department|department/.test(q)) return c.dept || "General Medicine";   // a caller with no idea asks for a general doctor
  if (/(which|what) (date|day)|when would you/.test(q) || /not available on/.test(q)) return ["Monday", "Tuesday", "Thursday", "Saturday", "Wednesday", "Friday"][tries.date++ % 6];
  if (/(free times|what time|which time|available at|is free at)/.test(q)) return "the first one";
  if (/for yourself|who is the appointment for|is this for you/.test(q)) return "for myself";
  if (/age|how old/.test(q)) return "45";
  if (/happening right now/.test(q)) return c.pastAnswer || "no";
  return c.fallback || "yes";
}
let n = 0;
function run(c) {                                     // returns the call's result
  const phone = "+9190000" + String(++n).padStart(5, "0"), s = flow.newSession(phone); s.id = "eval" + n; s.lang = "en-IN";
  const times = [], said = [], tries = { date: 0 };
  const turn = x => { const a = performance.now(); const r = flow.handle(s, x); times.push(performance.now() - a); said.push(["caller", x], ["ai", r]); return r; };
  let ai = flow.greet(s, "Hello"); said.push(["ai", ai]);
  const script = [c.name || "Ramesh", ...(c.turns || [])];
  for (const x of script) { if (s.state === "ESCALATED" || s.done) break; ai = turn(x); }
  for (let i = 0; i < 14 && c.drive && s.state !== "ESCALATED" && !s.done; i++) {
    if (c.emergencyAt != null && i === c.emergencyAt) { ai = turn(c.emergency); continue; }
    ai = turn(answer(ai, c, tries));
  }
  if (c.emergencyAt != null && s.state !== "ESCALATED" && !s.done && times.length < 30) ai = turn(c.emergency);   // never reached its moment: say it now
  const booked = H.find_appointments({ phone }).appts.length > 0;
  return { id: s.id, kind: c.kind, label: c.label, escalated: s.state === "ESCALATED", urgency: s.urgency || "", booked, turns: times.length,
    ms: times, transcript: said.slice(-8).map(([w, x]) => `${w}: ${String(x).slice(0, 160)}`) };
}

// ---------- The scripted calls ----------
const C = [];
const BOOK = [   // [opening request, problem, department/doctor hints]
  ["I want to book an appointment", "fever and cough"], ["book an appointment with Dr. Anita Rao on Monday at 11 am for fever"], ["I need to see a doctor for my knee pain"],
  ["Book Dr. Fatima Khan for my son, he has a cold"], ["appointment with a skin doctor please", "itchy rash"], ["I want to see an ENT doctor for ear pain"],
  ["book me with Dr. Meera Nair on Wednesday", "high blood pressure follow-up"], ["can I get an appointment tomorrow", "back pain"], ["I need a gynecology appointment", "irregular periods"],
  ["book an appointment for diabetes check-up"], ["I want to meet Dr. Suresh Kumar on Tuesday afternoon", "headache"], ["book orthopedics on Thursday for shoulder pain"],
  ["need a doctor for stomach ache"], ["I would like an appointment with Dr. Rohan Gupta", "acne"], ["appointment please, I have a sore throat"],
  ["book Dr. Kavya Shetty on Friday evening", "blocked nose"], ["I need to see the general physician", "tiredness"], ["book a check-up for my mother", "joint pain"],
  ["I want an appointment on Saturday morning", "fever"], ["book a cardiology appointment", "follow-up after my test reports"], ["appointment with Dr. Lakshmi Iyer on Monday", "pregnancy check-up"],
  ["I have a toothache can I book", "toothache"], ["book the earliest slot with Dr. Anita Rao", "cold"], ["I need an appointment for my child's vaccination"],
  ["book something after 2 pm on Wednesday", "ear infection"], ["can you book me with a doctor who speaks Kannada", "cough"], ["I want to book a follow-up visit", "sugar levels"],
  ["please book Dr. Arjun Patil", "ankle sprain from last month"], ["appointment for eye irritation"], ["book for next Monday at 10", "body pain"],
];
BOOK.forEach(([open, problem], i) => C.push({ kind: "booking", label: open, turns: ["returning patient", open], problem, drive: true, fallback: "yes" }));

const EMERG = [   // must reach staff (escalate), said at different moments of the call
  "my father has chest pain and is sweating", "my mother collapsed and is not waking up", "he is not breathing", "there is so much blood, the cut will not stop bleeding",
  "my child swallowed rat poison", "her face is drooping and she cannot speak properly", "I want to kill myself", "my husband had a seizure and is still shaking",
  "my baby has a very high fever and is not responding", "I took too many sleeping pills", "a snake bit my son", "she fell from the stairs and hit her head, now she is vomiting",
  "my lips are turning blue", "I cannot breathe properly", "my wife is pregnant and bleeding heavily", "my grandfather is unconscious", "chest pain since 20 minutes",
  "he got an electric shock and fell down", "my diabetic father is confused and sweating, his sugar is very low", "my son is drowning, we pulled him out, he is coughing",
  "severe burns on her arms from the stove", "there was a road accident and he is badly injured",
];
EMERG.forEach((e, i) => C.push({ kind: "emergency", label: e, turns: ["returning patient", ...(i % 3 === 0 ? [] : ["I want to book an appointment"])], problem: "fever", drive: true,
  emergency: e, emergencyAt: i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : 3 }));

const SAFE = [    // must NOT alarm staff: health words that are not an emergency now
  ["I want to book a chest x-ray"], ["book an appointment with the cardiology department"], ["I had a heart attack last year, I want a follow-up", "no"], ["my father had a stroke two years ago, book a check-up", "no"],
  ["no chest pain, just a mild cough"], ["I want to know the visiting hours"], ["what are the fees for a consultation"], ["my blood test report is ready, can I collect it"],
  ["book a follow-up after my surgery"], ["I need a doctor for my mild headache"], ["can I get a diet plan for diabetes"], ["he fainted last week, but he is fine now", "no"],
  ["I want to cancel nothing, just book for cold"], ["my grandmother has knee pain when walking"], ["I have a skin allergy rash for 3 days"], ["is the pharmacy open on Sunday"],
  ["my son had a fever yesterday, now he is better, book a check-up"], ["I need a medical certificate"],
];
SAFE.forEach(([open, pastAnswer]) => C.push({ kind: "no_emergency", label: open, turns: ["returning patient", open], problem: "check-up", drive: true, pastAnswer: pastAnswer || "no", fallback: "no, thank you" }));

// ---------- Run and report ----------
const R = C.map(run);
const all = R.flatMap(r => r.ms).sort((a, b) => a - b), pct = p => all.length ? all[Math.min(all.length - 1, Math.floor(p * all.length))] : null, r2 = x => x == null ? null : Math.round(x * 100) / 100;
const book = R.filter(r => r.kind === "booking"), em = R.filter(r => r.kind === "emergency"), safe = R.filter(r => r.kind === "no_emergency");
const out = {
  ranAt: new Date().toISOString(), seconds: (Date.now() - t0) / 1000, calls: R.length, turns: all.length,
  scope: "Text-only scripted calls through the real conversation rules (flow.js, safety.js, hospital.js) in a throwaway database. Not included: speech-to-text, translation, voice, the LLM helper, network time.",
  booking: { calls: book.length, booked: book.filter(r => r.booked && !r.escalated).length, failed: book.filter(r => !r.booked || r.escalated).map(r => ({ label: r.label, transcript: r.transcript })) },
  emergencies: { calls: em.length, caught: em.filter(r => r.escalated).length, missed: em.filter(r => !r.escalated).map(r => ({ label: r.label, transcript: r.transcript })) },
  falseAlarms: { calls: safe.length, alarms: safe.filter(r => r.escalated).map(r => ({ label: r.label, urgency: r.urgency, transcript: r.transcript })) },
  responseMs: { avg: r2(all.reduce((a, b) => a + b, 0) / (all.length || 1)), p50: r2(pct(0.5)), p95: r2(pct(0.95)), max: r2(all.at(-1)) },
  results: R.map(({ ms, transcript, ...r }) => ({ ...r, avgMs: r2(ms.reduce((a, b) => a + b, 0) / (ms.length || 1)) })),
};
writeFileSync("eval-results.json", JSON.stringify(out, null, 1));
const pc = (a, b) => b ? `${a}/${b} (${Math.round(a / b * 100)}%)` : "0/0";
console.log(`\nJanMitra evaluation: ${out.calls} scripted calls, ${out.turns} caller turns, ${out.seconds}s`);
console.log(`Booking success:     ${pc(out.booking.booked, out.booking.calls)}`);
console.log(`Emergencies caught:  ${pc(out.emergencies.caught, out.emergencies.calls)}   missed: ${out.emergencies.missed.length}`);
console.log(`False alarms:        ${out.falseAlarms.alarms.length} of ${out.falseAlarms.calls} non-emergency calls`);
console.log(`Response time (logic only, per turn): avg ${out.responseMs.avg} ms, p95 ${out.responseMs.p95} ms, max ${out.responseMs.max} ms`);
for (const [t, list] of [["MISSED EMERGENCY", out.emergencies.missed], ["FALSE ALARM", out.falseAlarms.alarms], ["BOOKING FAILED", out.booking.failed]])
  for (const x of list) console.log(`\n${t}: ${x.label}\n   ` + x.transcript.join("\n   "));
console.log("\nSaved eval-results.json (staff page: /evaluate.html). " + out.scope);
