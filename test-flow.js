// Run:  npm.cmd test      -> checks that an emergency gets through at every step of the call, and that normal requests do not alarm staff
process.env.DB_FILE = ":memory:";                      // throwaway database: tests never touch janmitra.db
const flow = await import("./flow.js");
flow.setAuditSink(null); console.log = () => {};       // keep the output to the results
const call = (lang = "en-IN") => { const s = flow.newSession("+919876543210"); s.id = "test"; s.lang = lang; flow.greet(s, "Hello"); return s; };
const midCall = () => { const s = call(); flow.handle(s, "Ramesh"); return s; };   // past the name question, in the middle of the call
const ready = () => { const s = midCall(); flow.handle(s, "new patient"); flow.handle(s, "no"); return s; };   // identified (family number skipped), at "How can I help you?"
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
  ["booking: a child's fever goes to Pediatrics", () => { const s = ready(); flow.handle(s, "book an appointment"); flow.handle(s, "my child has fever"); flow.handle(s, "Arun"); return /Pediatrics/.test(flow.handle(s, "five years")); }],
  ["caregiver: 'for my mother' asks the patient's name, then age, then her phone", () => { const s = ready(); flow.handle(s, "book an appointment for my mother");
    const a = flow.handle(s, "knee pain"), b = flow.handle(s, "her name is lakshmamma"), c = flow.handle(s, "seventy two"), d = flow.handle(s, "no");
    return /for your mother.*her name/.test(a) && /How old is she/.test(b) && /own mobile phone/.test(c) && /Orthopedics/.test(d) && s.b.patient.name === "Lakshmamma" && s.b.patient.age === 72; }],
  ["caregiver: 'my father has back pain' at the main question starts a booking for him", () => { const s = ready(); return /for your father.*his name/.test(flow.handle(s, "my father has back pain")); }],
  ["caregiver: a son aged 8 goes to Pediatrics and is not asked for a phone", () => { const s = ready(); flow.handle(s, "my son has a cough"); flow.handle(s, "Arun"); const r = flow.handle(s, "8");
    return /Pediatrics/.test(r) && !/mobile phone/.test(r); }],
  ["caregiver: booked in the patient's name, both phones get reminders, caller becomes her family contact", () => { const s = ready(); flow.handle(s, "book for my mother");
    flow.handle(s, "joint pain"); flow.handle(s, "Kamala"); flow.handle(s, "70"); flow.handle(s, "9 8 1 1 1 2 2 2 3 3"); flow.handle(s, "yes");
    flow.handle(s, "next saturday"); flow.handle(s, "first"); const r = flow.handle(s, "yes");
    const a = H.upcoming_appointments().find(x => x.name === "Kamala"), rem = flow.reminders.filter(x => x.apptId === a?.id);
    return /Kamala's appointment is confirmed/.test(r) && a.age === 70 && /Ramesh, for their mother/.test(a.bookedBy)
      && rem.some(x => x.phone === "+919811122233" && /your appointment/.test(x.text || "")) && rem.some(x => x.phone === s.phone && /Kamala's appointment/.test(x.text || ""))
      && H.get_family({ phone: "+919811122233" }) === s.phone && H.find_appointments({ phone: "+919811122233" }).appts.some(x => x.id === a.id); }],
  ["caregiver: safety first, 'my mother has chest pain' is an emergency", () => { const s = ready(); flow.handle(s, "my mother has chest pain"); return s.state === "ESCALATED"; }],
  ["caregiver: not triggered by 'I have knee pain' or 'my mother tongue is Kannada'", () => !flow.caregiverOf("I have knee pain") && !flow.caregiverOf("my mother tongue is kannada") && !!flow.caregiverOf("it is for my grandmother")],
  ["booking: a named department still wins", () => { const s = ready(); flow.handle(s, "book a cardiology appointment"); flow.handle(s, "fever"); return s.b.doctor?.dept === "Cardiology"; }],
  ["booking: unknown problem asks for the department", () => { const s = ready(); flow.handle(s, "book an appointment"); return /Which department/.test(flow.handle(s, "I don't know")); }],
  ["booking: describing symptoms is not refused as medical advice", () => { const s = ready(); flow.handle(s, "book an appointment"); return !/cannot give medical advice/.test(flow.handle(s, "I have a skin rash, what disease do I have")); }],
  ["booking: complaint saved with the appointment, in English", () => { const s = ready(); flow.handle(s, "book an appointment"); flow.handle(s, "skin rash on my arm"); flow.handle(s, "next saturday"); flow.handle(s, s.b.slots ? "first" : "x");
    flow.handle(s, "yes"); const a = s.p.requests.find(x => /Booked/.test(x)); return !!a && /Skin rash on my arm/.test(JSON.stringify(H.upcoming_appointments())); }],
  ["family: a new patient is asked for a family number", () => { const s = midCall(); return /family member's phone number/.test(flow.handle(s, "new patient")); }],
  ["family: a returning patient is not asked", () => { const s = midCall(); return !/family member/.test(flow.handle(s, "I have visited before")); }],
  ["family: not asked again when already on file", () => { const s = midCall(); s.family = "+919812345678"; return !/family member/.test(flow.handle(s, "new patient")); }],
  ["family: spoken number with 'double' is read back, saved on yes", () => { const s = midCall(); flow.handle(s, "new patient");
    const r = flow.handle(s, "nine eight double four five one two three four five"); flow.handle(s, "yes");
    return /9 8 4 4 5 1 2 3 4 5/.test(r) && s.family === "+919844512345" && H.get_family({ phone: s.phone }) === "+919844512345"; }],
  ["family: digits with +91 work, 'no' lets the caller say it again", () => { const s = midCall(); flow.handle(s, "new patient"); flow.handle(s, "+91 98765 43211"); const r = flow.handle(s, "no");
    return /again/.test(r) && s.step === "family"; }],
  ["family: 'skip' moves on to the main question", () => { const s = midCall(); flow.handle(s, "new patient"); return /How can I help you/.test(flow.handle(s, "skip")); }],
  ["family: the caller's own number is refused", () => { const s = midCall(); flow.handle(s, "new patient"); return /your own number/.test(flow.handle(s, "9876543210")); }],
  ["info: 'is it free with my Ayushman card' answers from the hospital list", () => { const s = ready(); return /Ayushman Bharat cards are accepted/.test(flow.handle(s, "is treatment free with my ayushman card")); }],
  ["info: fee, address, documents, pharmacy, lab, wheelchair", () => { const ask = q => flow.handle(ready(), q);
    return /300 rupees/.test(ask("how much is the doctor fee")) && /MG Road/.test(ask("where is the hospital")) && /Aadhaar/.test(ask("what documents should I bring"))
      && /pharmacy/.test(ask("is there a medical shop")) && /laboratory/.test(ask("where can I do a blood test")) && /Wheelchairs/.test(ask("do you have a wheelchair")); }],
  ["info: asked before giving a name, then the name is still asked", () => { const s = call(); const r = flow.handle(s, "how much does it cost"); return /300 rupees.*May I have your name/.test(r) && !s.p.name; }],
  ["info: offers more help afterwards, and booking still works next", () => { const s = ready(); const r = flow.handle(s, "where is the hospital"); return /anything else/.test(r) && /health problem/.test(flow.handle(s, "book an appointment")); }],
  ["info: 'how much time' is the queue, not the fee", () => { const s = ready(); return !/300 rupees/.test(flow.handle(s, "how much time will I wait")); }],
  ["info: 'what to bring for Pediatrics' gives the department's own instructions", () => { const s = ready(); return /vaccination card/.test(flow.handle(s, "what should I bring for pediatrics")); }],
  ["info: safety first, 'chest pain, how much is the fee' is an emergency", () => { const s = ready(); flow.handle(s, "I have chest pain, how much is the fee"); return s.state === "ESCALATED"; }],
  ["info: a normal name is not mistaken for a question", () => { const s = call(); flow.handle(s, "Ramesh Kumar"); return s.p.name === "Ramesh Kumar"; }],
  ["past event: asks 'Is this happening right now?', does not alert yet", () => { const s = ready(); const r = flow.handle(s, "follow up after my heart attack last year"); return /happening right now/.test(r) && s.state !== "ESCALATED"; }],
  ["past event: a clear no continues the call with what they said", () => { const s = ready(); flow.handle(s, "I had an accident two years ago, I need to book a check up"); const r = flow.handle(s, "no");
    return s.state !== "ESCALATED" && /glad you are safe/.test(r) && /health problem/.test(r); }],
  ["past event: yes, unclear or 'still' alerts staff (HIGH)", () => [ "yes", "I am not sure", "no it is still happening" ].every(a => { const s = ready(); flow.handle(s, "follow up after my heart attack last year"); flow.handle(s, a); return s.state === "ESCALATED" && s.urgency === "HIGH"; })],
  ["past event: a new symptom in the answer alerts at once", () => { const s = ready(); flow.handle(s, "my father had a stroke in 2023"); flow.handle(s, "no but now he is not breathing"); return s.state === "ESCALATED"; }],
  ["denial: 'no chest pain, just a cough' is not an emergency; 'no chest pain but I cannot breathe' is", () => { const a = ready(); flow.handle(a, "no chest pain, just a cough"); const b = ready(); flow.handle(b, "no chest pain but I can't breathe");
    return a.state !== "ESCALATED" && b.state === "ESCALATED"; }],
  ["new wording mid-booking escalates: 'he drank pesticide' at the date question", () => { const s = ready(); flow.handle(s, "book an appointment"); flow.handle(s, "fever"); flow.handle(s, "he drank pesticide"); return s.state === "ESCALATED" && s.urgency === "HIGH"; }],
  ["no false alarm: 'can you help me book an appointment'", () => { const s = ready(); flow.handle(s, "can you help me book an appointment"); return s.state !== "ESCALATED"; }],
  ["no false alarm: 'I need an urgent appointment'", () => { const s = ready(); flow.handle(s, "I need an urgent appointment"); return s.state !== "ESCALATED"; }],
];
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => process.stdout.write(x + "\n"));
process.stdout.write(`Emergency-at-any-moment checks: ${pass}/${T.length}\n`);
process.exit(pass === T.length ? 0 : 1);
