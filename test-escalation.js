// Run: npm.cmd test -> safe escalation checks (Stage 4). Fake clock and fake SMS: nothing is sent.
process.env.DB_FILE = ":memory:"; process.env.ESC_STEP_SECONDS = "20"; process.env.ESC_MAX_ROUNDS = "15";
const esc = await import("./escalation.js"), flow = await import("./flow.js");
const L = esc.contacts({ STAFF_CONTACTS: "Asha:9876500001, Ravi:9876500002, Meena:9876500003" });
const T0 = Date.parse("2026-12-25T10:00:00Z");
const mk = (urgency = "MEDIUM") => esc.open({ id: "H1", urgency, ts: new Date(T0).toISOString(), name: "Ramesh", patient: "Ramesh", lang: "kn-IN", problem: "chest pain", reason: "Chest pain", callerEnd: "3210" }, L, T0);
const fake = () => { const log = []; return { log, send: async (c, h, k, round) => { log.push({ to: c.name, round, k }); return "sent"; } }; };
const names = (log, round) => log.filter(x => x.round === round).map(x => x.to).join(",");

const T = [
  ["contacts: ordered Name:phone list; STAFF_PHONE still works", async () => L.map(c => c.name).join() === "Asha,Ravi,Meena" && L[1].phone === "9876500002"
    && esc.contacts({ STAFF_PHONE: "9000000001,9000000002" }).map(c => c.name).join() === "Staff 1,Staff 2"],
  ["MEDIUM: first contact at once, the next after 20 s, then the next", async () => { const h = mk(), f = fake();
    await esc.tick(h, L, f.send, T0); await esc.tick(h, L, f.send, T0 + 10000); await esc.tick(h, L, f.send, T0 + 20000); await esc.tick(h, L, f.send, T0 + 40000);
    return f.log.map(x => x.to).join() === "Asha,Ravi,Meena"; }],
  ["MEDIUM: after the list, everyone is alerted", async () => { const h = mk(), f = fake(); for (let i = 0; i < 4; i++) await esc.tick(h, L, f.send, T0 + i * 20000); return names(f.log, 4) === "Asha,Ravi,Meena"; }],
  ["HIGH: everyone at once, and again every 20 s until someone accepts", async () => { const h = mk("HIGH"), f = fake();
    await esc.tick(h, L, f.send, T0); await esc.tick(h, L, f.send, T0 + 20000); esc.accept(h, "Ravi", T0 + 25000); await esc.tick(h, L, f.send, T0 + 40000);
    return names(f.log, 1) === "Asha,Ravi,Meena" && names(f.log, 2) === "Asha,Ravi,Meena" && !f.log.some(x => x.round === 3); }],
  ["only one person can accept; the time to accept is recorded", async () => { const h = mk("HIGH"); const a = esc.accept(h, "Asha", T0 + 12000), b = esc.accept(h, "Ravi", T0 + 13000);
    return a.ok && !b.ok && /Asha/.test(b.reason) && h.acceptedBy === "Asha" && h.acceptSec === 12 && esc.status(h).state === "accepted"; }],
  ["Accept and Resolved are separate; Resolved stops the alerts", async () => { const h = mk(), f = fake(); esc.accept(h, "Meena", T0 + 5000);
    const s1 = esc.status(h).state; esc.resolve(h, "Meena", T0 + 60000); await esc.tick(h, L, f.send, T0 + 80000);
    return s1 === "accepted" && h.handled && esc.status(h).state === "resolved" && f.log.length === 0 && !esc.resolve(h, "x").ok; }],
  ["status shows a countdown to the next alert", async () => { const h = mk(), f = fake(); await esc.tick(h, L, f.send, T0); const s = esc.status(h, T0 + 5000); return s.state === "alerting" && s.nextInSec === 15; }],
  ["each contact has a secret key; a wrong key is refused", async () => { const h = mk(); return esc.keyOwner(h, h.esc.keys[1], L) === "Ravi" && esc.keyOwner(h, "guess", L) === null && esc.keyOwner(h, "", L) === null && h.esc.keys[0] !== h.esc.keys[1]; }],
  ["carries on after a restart: state survives a save and load", async () => { const h = mk("HIGH"), f = fake(); await esc.tick(h, L, f.send, T0);
    const back = JSON.parse(JSON.stringify(h)); await esc.tick(back, L, f.send, T0 + 20000); return names(f.log, 2) === "Asha,Ravi,Meena" && esc.isOpen(back); }],
  ["stops reminding after the limit, and the page says no one accepted", async () => { const h = mk("HIGH"), f = fake(); for (let i = 0; i < 20; i++) await esc.tick(h, L, f.send, T0 + i * 20000);
    return h.esc.round === 15 && esc.status(h).state === "unaccepted"; }],
  ["the staff card: patient, caller, language, problem, urgency, done, needed, location", async () => { const h = mk("HIGH"); h.landmark = "near the bus stand"; h.family = "…4567"; const c = esc.card(h);
    return c.patient === "Ramesh" && /3210/.test(c.caller) && c.language === "kn-IN" && c.problem === "chest pain" && c.urgency === "HIGH" && c.done.some(x => /Family/.test(x)) && /Call the caller back now/.test(c.needed) && c.location === "near the bus stand"; }],
  ["the SMS carries the card and the accept link", async () => { const h = mk("HIGH"); const t = esc.smsText(h, L[0], "https://x/accept.html?id=H1&k=abc"); return /HIGH ALERT for Asha/.test(t) && /chest pain/.test(t) && /accept\.html\?id=H1&k=abc/.test(t); }],
  ["the caller is told honestly: who accepted, or that nobody has yet after a minute", async () => { const a = mk("HIGH"); esc.accept(a, "Asha", T0 + 9000); const ua = esc.callerUpdate(a, T0 + 10000), again = esc.callerUpdate(a, T0 + 11000);
    const b = mk("HIGH"); const early = esc.callerUpdate(b, T0 + 30000), late = esc.callerUpdate(b, T0 + 61000), soon = esc.callerUpdate(b, T0 + 70000);
    return /Asha from our staff/.test(ua) && again === null && early === null && /no staff member has answered yet/.test(late) && /112/.test(late) && soon === null; }],
  ["the caller is never told 'connecting you'", async () => { const s = flow.newSession("+919876543210"); s.id = "t"; s.lang = "en-IN"; flow.greet(s, "Hello"); flow.handle(s, "Ramesh");
    const r = flow.handle(s, "my father has chest pain"), r2 = flow.handle(s, "near the temple"), r3 = flow.handle(s, "hello?");
    return ![r, r2, r3].some(x => /connecting you/i.test(x)) && /alerted/.test(r) && /alerted/.test(r3); }],
];
let pass = 0; const out = [];
for (const [name, fn] of T) { let ok = false; try { ok = await fn(); } catch (e) { out.push("ERROR in " + name + ": " + e.message); } if (ok) pass++; else out.push("FAIL: " + name); }
out.forEach(x => console.log(x)); console.log(`Safe escalation checks: ${pass}/${T.length}`); process.exit(pass === T.length ? 0 : 1);
