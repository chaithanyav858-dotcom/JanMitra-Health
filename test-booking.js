// Run: npm.cmd test -> natural booking checks (Stage 3). Throwaway database, no paid APIs.
process.env.DB_FILE = ":memory:";
const flow = await import("./flow.js"), H = await import("./hospital.js"), llm = await import("./llm.js"), { timesKept } = await import("./say-check.js");
const { db } = await import("./db.js"); db.exec("DELETE FROM appointments");   // the made-up demo bookings are always for tomorrow: without them the result does not depend on the weekday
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
  ["only the problem is said, with no word like 'book': it goes to the right department, and a date said with it is kept", () => { const go = x => { const s = call(); const r = say(s, x); return s.step === "date" ? s.b.doctor.dept : s.step === "doctor" ? s.b.docs[0].dept : r; };
    const s = call(); say(s, "my knee is paining, i want to come on thursday"); const got = [go("my knee is paining"), go("I have fever"), go("no knee pain, just fever"), go("skin rash since two days"), go("thank you, bye")]; if (s.step !== "slot") console.log("   got:", s.step, got.join(" | "));
    return got.slice(0, 4).join() === "Orthopedics,General Medicine,General Medicine,Dermatology" && /goodbye|take care/i.test(got[4]) && s.step === "slot" && s.b.doctor.name === "Dr. Arjun Patil"; }],
  ["a request said at the name question is kept: no menu and no 'what is the problem' afterwards (a mentor's real call)", () => {
    const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); const a = say(s, "I want to book an appointment for knee pain"), b = say(s, "Ramesh"), c = say(s, "returning patient");
    return /Okay, an appointment for knee pain\. First, may I have your name/.test(a) && s.p.name === "Ramesh" && /Thank you Ramesh/.test(b) && /Orthopedics/.test(c) && s.step === "date" && !/How can I help|health problem/.test(a + b + c); }],
  ["the same at the language question, at 'new or visited before', and after the family question", () => {
    const n = first => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; return [s, flow.greet(s, "Hello", first)]; }, [x, g] = n("I want to book an appointment for knee pain"); const xr = say(x, "Hi, I am Sita", "new patient", "no");
    const [y] = n(); const y1 = say(y, "Ramesh", "I want an appointment for skin rash"), y2 = say(y, "I have visited before"), [z, zg] = n("English");
    const [v] = n(), vr = say(v, "I have a knee pain. I need to book an appointment."); if (!/^Okay, an appointment for knee pain\./.test(vr)) return false;
    return /an appointment for knee pain\. First/.test(g) && x.p.name === "Sita" && x.step === "date" && !/How can I help/.test(xr) && y.step === "date" && /skin rash.*new patient/.test(y1) && /Dermatology/.test(y2) && y.p.patientType === "returning" && /May I have your name\?$/.test(zg) && !z.early; }],
  ["name and request in one sentence are both understood; real names are never taken for requests", () => {
    const n = t => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, t); return s; };
    const a = n("My name is Ramesh Kumar and I want to book an appointment for fever tomorrow"), b = n("Ramesh, I want to see a doctor"), c = n("Yeah, I want to book an appointment, which doctors are available right now?");
    return a.p.name === "Ramesh Kumar" && /fever tomorrow/.test(a.early) && b.p.name === "Ramesh" && !!b.early && !c.p.name && c.step === "name" && ["Baby Rani", "Sita Devi", "Yes, Ramesh.", "my name is lakshmi", "It's Farah.", "Chaitanya"].every(x => { const s = n(x); return s.step === "ptype" && !s.early && !/yes|name|it's/i.test(s.p.name); }); }],
  ["an emergency in that first sentence still goes to staff at once; an old illness is asked about only once", () => {
    const n = (...t) => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); say(s, ...t); return s; }, e = n("I want to book an appointment, my father has chest pain"), p = n("I had a heart attack last year, I want to book an appointment", "no", "Ravi", "returning patient");
    return e.state === "ESCALATED" && e.urgency === "HIGH" && p.state === "BOOKING" && p.step === "date" && !p.skipPast; }],
  ["date and time said early are used, not asked again; 'fever since Monday' is not a date", () => {
    const a = call(); say(a, "book", "knee pain, thursday at 10 am"); const b = call(); say(b, "book", "fever", "Anita Rao on friday at 10 am"); const c = call(); say(c, "book", "fever since monday", "anita rao");
    return a.b.doctor.dept === "Orthopedics" && a.b.time === 600 && a.step === "confirm" && b.b.time === 600 && b.step === "confirm" && c.step === "date" && !c.b.pre?.date; }],
  ["'which doctor for skin rash?' then 'book it': the problem is not asked again", () => { const a = call(), t = say(a, "which doctor is available for skin rash"), r = say(a, "okay please book an appointment"), b = call(); say(b, "when is the doctor available", "knee pain"); const q = say(b, "book an appointment");
    return /Rohan Gupta sees/.test(t) && a.step === "date" && /Dermatology/.test(r) && /Orthopedics/.test(q); }],
  ["every way of saying 'no, that is all' after a booking leads to the payment question, and then goodbye", () => {
    const old = process.env.PAYMENT_DEMO; process.env.PAYMENT_DEMO = " 1 "; try { return ["no", "No, thank you.", "that's all", "No, I don't need any help.", "I don't need anything else", "No, I am fine.", "no need"].every((x, i) => { const s = call("Asha" + "abcdefg"[i]); say(s, "book Dr. Anita Rao for fever", "next monday", "first", "yes"); const q = say(s, x), b = say(s, "2"); return s.p.booked?.length === 1 && /pay now by UPI/.test(q) && s.done && /Goodbye/.test(b); })
      && (() => { const s = call("Ashaz"); say(s, "book Dr. Anita Rao for fever", "next monday", "first", "yes"); const r = say(s, "I don't want to cancel but my mother has knee pain"); return !s.done && !/UPI/.test(r); })(); } finally { if (old == null) delete process.env.PAYMENT_DEMO; else process.env.PAYMENT_DEMO = old; } }],
  ["'Thank you' at the name question is not a name; 'Thank you, I am Ramesh' is", () => { const n = t => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); const r = flow.handle(s, t); return [s, r]; }, [a, r] = n("Thank you."), [b] = n("Thank you, I am Ramesh");
    return !a.p.name && a.step === "name" && /did not catch your name/.test(r) && b.p.name === "Ramesh"; }],
  ["'naale' (tomorrow) heard as 'Along with.' is understood at the date question only, and is read back", () => { const s = call(); say(s, "book an appointment", "fever", "anyone is fine"); const at = s.step; say(s, "Along with."); const d = new Date(); d.setDate(d.getDate() + 1); const o = call(), r = say(o, "Along with.");
    return at === "date" && (s.b.date === H.dkey(d) || !!s.b.alt) && !o.b?.date && o.step === "intent"; }],
  ["words as speech-to-text really returned them: 'Sanjay' is evening, 'Firstly' is the first one, 'Nobody is wrong' is anyone", () => { const s = call(); say(s, "book an appointment", "fever", "Nobody is wrong.", "wednesday", "Sanjay"); const off = s.b.offered, step1 = s.step; say(s, "Firstly.");
    const n = flow.newSession("+919876500001"); n.lang = "en-IN"; flow.greet(n, "Hello"); flow.handle(n, "Sanjay"); return n.p.name === "Sanjay" && step1 === "slot" && off.every(x => x >= 960) && s.step === "confirm" && s.b.time === off[0]; }],
  ["'I came first' (I have come before) is a returning patient; 'first time' and 'never came before' are new", () => { const go = x => { const s = flow.newSession("+919876500002"); s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, "Geeta"); flow.handle(s, x); return s.p.patientType; };
    return ["I came first.", "I have come before", "I was here earlier", "yes, visited before"].every(x => go(x) === "returning") && ["I am a new patient", "first time", "this is the first time I have come", "I have never come before", "I have not been here before"].every(x => go(x) === "new"); }],
  ["the problem said at the family-number question is not lost; a number, 'my son's number is...' and 'no' still work", () => { const go = x => { const s = flow.newSession("+919876500003"); s.id = "f"; s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, "Geeta"); flow.handle(s, "new patient"); const at = s.step; flow.handle(s, x); return [at, s]; };
    const [a, k] = go("My knee is hurting. I need to see a doctor on thursday."), [, m] = go("My mother has a fever"), [, n] = go("my son's number is 98765 43210"), [, z] = go("no");
    return a === "family" && k.step === "slot" && k.b.doctor.dept === "Orthopedics" && m.step === "patientName" && n.step === "familyConfirm" && z.step === "intent"; }],
  ["a problem said together with 'I need to see a doctor' is never asked again, and the doctor's list shows only the problem", () => { const go = x => { const s = call(); const r = say(s, x); return /what is the health problem/.test(r) ? "ASKED AGAIN" : s.b.problem + "|" + s.step; };
    const got = ["I have a fever, I need to see a doctor.", "My knee is hurting. I need to see a doctor on Thursday.", "I need a doctor, my skin is itching", "I want to book an appointment because I have a cough"].map(go), plain = ["book an appointment", "I need to see a doctor", "book an appointment with a skin doctor"].map(x => { const s = call(); return /health problem/.test(say(s, x)); });
    const ok = got.join() === "I have a fever|doctor,My knee is hurting|slot,My skin is itching|date,I have a cough|doctor" && plain.every(Boolean); if (!ok) console.log("   got:", got.join(), plain.join()); return ok; }],
  ["part of a word is not a symptom: 'years' is not ears, 'kitchen' is not an itch", () => ["I had an accident two years ago", "I fell in the kitchen", "I am retired"].every(x => flow.prefill(x.toLowerCase()).problem === null) && flow.prefill("my ears are paining").problem !== null
    && ["my knee is paining since last year", "I live near the temple and my knee hurts"].every(x => { const s = call(); say(s, x); return s.b.doctor?.dept === "Orthopedics"; }) && (() => { const s = call(); say(s, "book an appointment", "ear pain"); return s.b.doctor?.dept === "ENT"; })()],
  ["'fever for 2 to 3 days' is a problem, not a time", () => flow.prefill("i have had fever for 2 to 3 days").range === null],
  ["'anyone is okay', said many ways: the date is asked, then a doctor who speaks the caller's language", () => { const go = (lang, x) => { const s = call("Any"); s.lang = lang; say(s, "book an appointment", "fever", x); const asked = s.step; const r = say(s, "wednesday"); return asked === "date" && s.step === "slot" ? s.b.doctor.name + (/speaks/.test(r) ? "+" : "") : s.step; };
    const ways = ["anyone is okay", "no preference", "you choose", "both are fine", "I don't mind", "it doesn't matter", "whoever is available", "either is fine", "who is the best doctor", "You tell", "You only choose", "Any doctor will do", "Whoever is there, it will happen"];
    const kn = ways.map(x => go("kn-IN", x)), ta = ways.map(x => go("ta-IN", x)); if (new Set(kn).size > 1 || new Set(ta).size > 1) console.log("   got:", kn.join(), ta.join());
    return kn.every(x => x === "Dr. Anita Rao+") && ta.every(x => x === "Dr. Suresh Kumar+"); }],
  ["no preference: the doctor with fewer bookings that day, when language does not decide", () => { const day = H.dkey(flow.parseDate("thursday")); db.exec("DELETE FROM appointments"); for (const m of [540, 570]) H.book_appointment({ name: "F" + m, phone: "+9100" + m, doctorId: "d1", date: day, time: m });
    const s = call("Few"); say(s, "book an appointment", "fever", "anyone", "thursday"); return s.b.doctor.name === "Dr. Suresh Kumar"; }],
  ["no preference: a time only the other doctor has changes the doctor; naming a doctor is kept", () => { db.exec("DELETE FROM appointments"); const s = call("Sw"); s.lang = "kn-IN"; say(s, "book an appointment", "fever", "anyone", "thursday"); const d0 = s.b.doctor.name, r = say(s, "in the evening"), d1 = s.b.doctor.name;
    const n = call("Nm"); say(n, "book an appointment", "fever", "Dr. Anita Rao", "thursday"); const r2 = say(n, "in the evening");
    return d0 === "Dr. Anita Rao" && d1 === "Dr. Suresh Kumar" && /available at that time/.test(r) && n.b.doctor.name === "Dr. Anita Rao" && /not available in the evening/.test(r2); }],
  ["no preference: a day off for one doctor gives the other; a day nobody works offers the nearest day", () => { const a = call("Sat"); a.lang = "ta-IN"; say(a, "book an appointment", "fever", "anyone", "saturday"); const b = call("Sun"), r = say(b, "book an appointment", "fever", "anyone", "sunday"); say(b, "yes");
    return a.b.doctor.name === "Dr. Anita Rao" && /No doctor in General Medicine is available on Sunday/.test(r) && /nearest available day/.test(r) && b.step === "slot"; }],
  ["'first available' is the nearest free day, not the 1st of the month; 'the first' still is", () => { const go = x => { const s = call("Fa"); say(s, "book an appointment", "a skin rash"); const near = [...Array(9)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() + i); return H.dkey(d); }).find(d => H.get_available_slots({ doctorId: s.b.doctor.id, date: d }).ok); say(s, x); return s.b.date === near; };
    return ["first available", "the earliest", "any day is fine", "next available date", "as soon as possible"].every(go) && flow.parseDate("the first").getDate() === 1; }],
];
function monday() { const d = new Date(); do d.setDate(d.getDate() + 1); while (d.getDay() !== 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }   // the next Monday, so the test does not depend on today's date
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = await fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => console.log(x)); console.log(`Natural booking checks: ${pass}/${T.length}`); process.exit(pass === T.length ? 0 : 1);
