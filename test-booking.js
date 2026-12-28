// Run: npm.cmd test -> natural booking checks (Stage 3). Throwaway database, no paid APIs.
process.env.DB_FILE = ":memory:";
const flow = await import("./flow.js"), H = await import("./hospital.js"), llm = await import("./llm.js"), { timesKept } = await import("./say-check.js");
(await import("./db.js")).db.exec("DELETE FROM appointments");   // the made-up demo bookings are always for tomorrow: without them the result does not depend on the weekday
const call = (name = "Ramesh") => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, name); flow.handle(s, "returning patient"); return s; };
const say = (s, ...xs) => xs.map(x => flow.handle(s, x)).at(-1);
const form = o => llm.validate({ intent: "unclear", doctor: null, department: null, date: null, time: null, time_after: null, time_before: null, time_pref: null, problem: null, patient_relation: null,
  patient_type: null, choice: null, correction: "none", info_topic: null, emergency_suspected: false, confidence: 0.9, ...o });

const T = [
  ["all details at once go straight to the read-back", () => { const s = call(); const r = say(s, "Book Dr. Anita Rao on Monday at 11 am for fever");
    return s.step === "confirm" && /Shall I book your appointment with Dr\. Anita Rao, on Monday.* at 11 AM/.test(r) && s.b.problem === "Fever"; }],
  ["a taken or outside-hours time offers the nearest free times instead", () => { const s = call(); const r = say(s, "book Dr. Anita Rao on Monday at 5 pm for a cough");
    return s.step === "slot" && /not available at 5 PM/.test(r) && /12:30 PM/.test(r); }],
  ["'anything after 12?' offers only times after 12", () => { const s = call(); say(s, "book Dr. Anita Rao on Monday for fever"); const r = say(s, "anything after 12?");
    return s.step === "slot" && s.b.offered.every(t => t >= 720) && s.b.offered.length > 0 && /12 PM/.test(r); }],
  ["morning, evening, earliest and latest", () => { const a = call(); say(a, "book Dr. Suresh Kumar on Monday for fever"); say(a, "in the evening");
    const b = call(); say(b, "book Dr. Anita Rao on Tuesday for fever"); const rb = say(b, "the latest one please");
    const c = call(); say(c, "book Dr. Anita Rao on Tuesday for fever"); const rc = say(c, "earliest");
    return a.b.offered.every(t => t >= 960) && /12:30 PM/.test(rb) && b.step === "confirm" && /9 AM/.test(rc) && c.step === "confirm"; }],
  ["'No, make it 12 PM' changes only the time", () => { const s = call(); say(s, "Book Dr. Anita Rao on Monday at 11 am for fever"); const d0 = s.b.date; const r = say(s, "No, make it 12 PM");
    return s.step === "confirm" && s.b.time === 720 && s.b.date === d0 && s.b.doctor.name === "Dr. Anita Rao" && s.b.problem === "Fever" && /12 PM/.test(r); }],
  ["changing only the date keeps the doctor and the time", () => { const s = call(); say(s, "Book Dr. Anita Rao on Monday at 11 am for fever"); const r = say(s, "no, make it Wednesday");
    return s.step === "confirm" && /Wednesday/.test(r) && s.b.time === 660 && s.b.doctor.name === "Dr. Anita Rao"; }],
  ["changing only the doctor keeps the date and problem", () => { const s = call(); say(s, "Book Dr. Anita Rao on Monday at 11 am for fever"); const d0 = s.b.date; const r = say(s, "no, make it Dr. Suresh Kumar");
    return s.b.doctor.name === "Dr. Suresh Kumar" && s.b.date === d0 && s.b.problem === "Fever" && /not available at 11 AM/.test(r); }],
  ["a fee question mid-booking is answered, then the same question again, nothing lost", () => { const s = call(); say(s, "book Dr. Anita Rao on Thursday for fever"); const step0 = s.step, off = [...s.b.offered];
    const r = say(s, "how much is the consultation fee?"); const r2 = say(s, "the first one");
    return step0 === "slot" && /300 rupees/.test(r) && /back to your booking/.test(r) && /Which time suits you/.test(r) && s.step === "confirm" && s.b.time === off[0] && s.b.problem === "Fever" && /Shall I book/.test(r2); }],
  ["the same patient cannot be booked twice at the same time", () => { const a = call("Lakshmi"); say(a, "Book Dr. Anita Rao on Friday at 11 am for fever", "yes");
    const b = call("Lakshmi"); const r = say(b, "Book Dr. Fatima Khan on Friday at 11 am for a rash", "yes");
    return a.p.requests.some(x => /Booked/.test(x)) && !b.p.requests.some(x => /Booked/.test(x)) && /already has an appointment at that time/.test(r); }],
  ["a day the doctor does not work offers the nearest free day; yes takes it", () => { const s = call(); say(s, "book Dr. Meera Nair for chest checkup"); const r = say(s, "Tuesday");
    const r2 = say(s, "yes"); return /not available on Tuesday/.test(r) && /nearest available day/.test(r) && s.step === "slot" && /Wednesday/.test(r2); }],
  ["a full day offers another doctor in the same department", () => { const s = call("Asha"); say(s, "book Dr. Anita Rao for fever"); const d = flow.parseDate("saturday");
    for (let m = 9 * 60; m < 13 * 60; m += 30) H.book_appointment({ name: "Filler " + m, phone: "+910000000" + m, doctorId: "d1", date: H.dkey(d), time: m });
    const r = say(s, "saturday"); return /not available on Saturday/.test(r) && /are taken/.test(r) && /nearest available day|is available on/.test(r); }],
  ["rescheduling reads back and needs a yes; no leaves the appointment as it was", () => { const s = call("Kiran"); say(s, "Book Dr. Anita Rao on Monday at 9:30 am for fever", "yes");
    const id = s.p.requests.find(x => /Booked/.test(x)).match(/ID (A\d+)/)[1], before = H.get_appointment({ id });
    const t = call("Kiran"); t.verified = true; say(t, "reschedule my appointment"); if (t.step === "pick") say(t, "first"); say(t, "Wednesday"); const r = say(t, "the first one");
    const moved = H.get_appointment({ id }); const r2 = say(t, "no");
    return /Shall I move your appointment/.test(r) && moved.date === before.date && moved.time === before.time && H.get_appointment({ id }).date === before.date && /Which date/.test(r2); }],
  ["language change: 'speak in Hindi', 'Kannada please'; ordinary requests are not switches", () =>
    flow.langSwitch("please speak in Hindi") === "hi-IN" && flow.langSwitch("Kannada please") === "kn-IN" && flow.langSwitch("can you talk to me in tamil") === "ta-IN"
      && flow.langSwitch("book an appointment") === null && flow.langSwitch("my mother has knee pain") === null],
  ["LLM: 'nah, let us do twelve instead' at the read-back -> only the time changes", async () => { const s = call(); say(s, "Book Dr. Anita Rao on Monday at 11 am for fever");
    const r = await llm.handleTurn(flow, s, "nah, let us do twelve instead", "", async () => ({ ok: true, ms: 3, data: form({ intent: "no", correction: "time", time: "12:00" }) }));
    return r.by === "llm" && s.step === "confirm" && s.b.time === 720 && /12 PM/.test(r.en); }],
  ["LLM: a whole booking said in odd words carries every detail", async () => { const s = call();
    const r = await llm.handleTurn(flow, s, "could rao madam see me day after christmas around eleven, got a fever", "", async () => ({ ok: true, ms: 3, data: form({ intent: "book", doctor: "Dr. Anita Rao", date: monday(), time: "11:00", problem: "fever" }) }));
    return r.by === "llm" && /Shall I book|not available/.test(r.en) && s.b.doctor?.name === "Dr. Anita Rao"; }],
  ["free times are said as ranges, not one by one", () => { const s = call(), r = say(s, "book Dr. Anita Rao on Tuesday for fever"); const s2 = call("Meena"); H.book_appointment({ name: "X", phone: "+911", doctorId: "d6", date: H.dkey(flow.parseDate("tuesday")), time: 630 });
    const r2 = say(s2, "book Dr. Lakshmi Iyer on Tuesday for a check up"); if (!/is available from 9 AM to 10:30 AM\. Also available from 11 AM to 1 PM\./.test(r2)) console.log("   got:", r2);
    return /is available .*from .* to 1 PM\. You can come at 9 AM, or 9:30 AM, or 10 AM\. Which time suits you/.test(r) && !/slot|press/i.test(r) && /is available from 9 AM to 10:30 AM\. Also available from 11 AM to 1 PM\./.test(r2); }],
  ["ranges: 'between 10 and 12', '2 to 4', the closing time and 10:15 all lead to a real time", () => { const go = (doc, x) => { const s = call("P" + x); say(s, "book Dr. " + doc + " on Friday for a check up"); return [s, say(s, x)]; };
    const [a, ra] = go("Lakshmi Iyer", "between 10 and 12"), [b, rb] = go("Suresh Kumar", "2 to 4"), [c, rc] = go("Lakshmi Iyer", "1 pm"), [d, rd] = go("Lakshmi Iyer", "at 10:15"), [e, re] = go("Lakshmi Iyer", "earliest");
    const again = say(a, "between 10 and 12");
    return /from 10 AM to 12 PM/.test(ra) && a.step === "confirm" && a.b.time === 600 && /at 10 AM/.test(again) && /from 2 PM to 4 PM/.test(rb) && c.b.time === 750 && /last appointment before 1 PM is at 12:30 PM/.test(rc) && d.step === "confirm" && /at 10 AM/.test(rd) && e.b.time === 540; }],
  ["a plain number is a time ('2' is 2 PM, '4' is 4 PM); the third one; more times; 3 PM; at 3", () => { const go = (...xs) => { const s = call("N" + xs.join("")); say(s, "book Dr. Suresh Kumar on Friday for a check up"); say(s, ...xs); return s.step === "confirm" ? s.b.time : s.step; };
    const got = [go("2"), go("2:30"), go("the third one"), go("4"), go("more", "the second one"), go("more", "more", "more", "the first one"), go("3 PM"), go("at 3"), go("2:30 to 3")];
    if (got.join() !== "840,870,900,960,960,840,900,900,870") console.log("   got:", got.join()); return got.join() === "840,870,900,960,960,840,900,900,870"; }],
  ["keypad: at the read-back, 1 books and 2 does not", () => { const a = call("KeyA"), b = call("KeyB"); for (const s of [a, b]) say(s, "book Dr. Kavya Shetty on Friday for ear pain", "the second one"); const sa = a.step; say(a, "1"); say(b, "2");
    return sa === "confirm" && a.p.requests.some(x => /Booked/.test(x)) && !b.p.requests.some(x => /Booked/.test(x)); }],
  ["translation check: a changed, missing or added clock time is caught; good translations pass", () => {
    const en = "Dr. Anita Rao is available from 9 AM to 10:30 AM.", two = "from 11 AM to 1 PM.", good = [[en, "ಬೆಳಿಗ್ಗೆ 9 ರಿಂದ 10:30 ರವರೆಗೆ"], [en, "प्रातः 9:00 बजे से 10:30 बजे"], [en, "प्रातः ९ बजे से १०:३० बजे"], ["at 4 PM", "16:00"], ["Option 2: 9:30 to 10 AM.", "ಎರಡನೇ: 9:30 ರಿಂದ 10"], ["Hello", "ನಮಸ್ಕಾರ"]],
      bad = [[en, "प्रातः 9:30 बजे से 10:30 बजे"], [two, "ಮಧ್ಯಾಹ್ನ 1 ರಿಂದ 1 ಗಂಟೆಯವರೆಗೆ"], [en, "ಬೆಳಿಗ್ಗೆ 10:30 ರವರೆಗೆ"], ["at 5 PM", "ಮಧ್ಯಾಹ್ನ"]];
    return good.every(x => timesKept(...x)) && !bad.some(x => timesKept(...x)); }],
  ["'my knee is paining for two weeks, book a doctor' goes to Orthopedics, not 'two weeks'", () => { const s = call(), r = say(s, "my knee is paining for two weeks, book a doctor"); return /Orthopedics/.test(r) && /knee/.test(s.b.problem.toLowerCase()); }],
  ["'fever for 2 to 3 days' is a problem, not a time", () => flow.prefill("i have had fever for 2 to 3 days").range === null],
];
function monday() { const d = new Date(); do d.setDate(d.getDate() + 1); while (d.getDay() !== 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }   // the next Monday, so the test does not depend on today's date
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = await fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => console.log(x)); console.log(`Natural booking checks: ${pass}/${T.length}`); process.exit(pass === T.length ? 0 : 1);
