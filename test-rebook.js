// Run: npm.cmd test -> "doctor unavailable" rebooking and smart waitlist checks (Stage 7). In-memory database, fake clock, fake calls and SMS.
process.env.DB_FILE = ":memory:";
const H = await import("./hospital.js"), RB = await import("./rebook.js"), flow = await import("./flow.js"), { db } = await import("./db.js");

let t = Date.now(); H.setClock(() => t);
const calls = [], sms = []; RB.setup({ contact: o => calls.push(o), notify: (to, text) => sms.push({ to, text }), log: () => {} });
const day = (wd, min = 3) => { const d = new Date(t); d.setDate(d.getDate() + min); while (d.getDay() !== wd) d.setDate(d.getDate() + 1); return H.dkey(d); };
const MON = day(1), WED = day(3, 9);
const book = (name, phone, doctorId, date, time) => { const r = H.book_appointment({ name, phone, doctorId, date, time, lang: "kn-IN" }); if (!r.ok) throw new Error("setup booking failed: " + r.reason); return r.appt; };
const a1 = book("Ramesh", "+919800000011", "d1", MON, 600), a2 = book("Sita", "+919800000012", "d1", MON, 630), a3 = book("Kiran", "+919800000013", "d1", MON, 660);
const offerCall = o => { const s = flow.newSession(o.phone); s.id = "o" + Math.random(); s.lang = o.lang; s.p.name = o.name; return [s, flow.startOfferCall(s, o)]; };
const refOf = name => calls.find(c => c.name === name).ref;
let job;

const T = [
  ["preview lists the affected patients (phone ends only) and starts nothing", () => {
    const p = RB.preview({ doctorId: "d1", date: MON });
    return p.ok && p.patients.length === 3 && p.patients.every(x => /^…\d{4}$/.test(x.phone)) && !H.on_leave({ doctorId: "d1", date: MON }) && calls.length === 0; }],
  ["a bad doctor or date is refused", () => !RB.preview({ doctorId: "d99", date: MON }).ok && !RB.start({ doctorId: "d1", date: "tomorrow" }).ok],
  ["confirm: the doctor is blocked for that day and every affected patient is called with a held slot", () => {
    const r = RB.start({ doctorId: "d1", date: MON, by: "Asha" }); job = r.job;
    const blocked = !H.get_available_slots({ doctorId: "d1", date: MON }).ok;
    return r.ok && blocked && calls.length === 3 && job.items.every(i => i.status === "calling" && i.offer) && calls.every(c => c.kind === "rebook" && c.lang === "kn-IN"); }],
  ["the nearest offer is another doctor of the same department on the same day", () => calls.every(c => /Dr\. Suresh Kumar/.test(c.slot) && c.slot.includes(H.fmtDate(MON)))],
  ["held slots cannot be taken by anyone else, and the same job cannot start twice", () => {
    const held = db.prepare("SELECT * FROM holds").all(), x = held[0];
    const other = H.book_appointment({ name: "Stranger", phone: "+919800000099", doctorId: x.doctorId, date: x.date, time: x.time });
    return held.length === 3 && new Set(held.map(h => h.time)).size === 3 && !other.ok && !RB.start({ doctorId: "d1", date: MON }).ok; }],
  ["the call says who is calling, that it is AI and saved, what changed, and asks yes or no", () => {
    const [, say] = offerCall(calls[0]); return /AI assistant/.test(say) && /saved/.test(say) && /Dr\. Anita Rao is not available/.test(say) && /10 AM/.test(say) && /Shall I move/.test(say) && /press 1 for yes/.test(say); }],
  ["yes: the appointment moves to the held slot, the hold is used up, an SMS is sent", () => {
    const o = calls.find(c => c.name === "Ramesh"), [s] = offerCall(o); RB.answered(o.ref);
    const r = flow.handle(s, "yes please"), a = H.get_appointment({ id: a1.id });
    return /Done\. Your appointment is now with Dr\. Suresh Kumar/.test(r) && s.done && a.doctorId === "d2" && a.status === "booked" && RB.status(o.ref) === "rebooked"
      && db.prepare("SELECT COUNT(*) c FROM holds").get().c === 2 && sms.some(m => m.to === "+919800000011" && /moved to Dr\. Suresh Kumar/.test(m.text)); }],
  ["no: nothing changes, the slot is released, and the patient goes on the staff follow-up list", () => {
    const o = calls.find(c => c.name === "Sita"), [s] = offerCall(o), held = db.prepare("SELECT * FROM holds WHERE owner=?").get(o.ref);
    const r = flow.handle(s, "no"), a = H.get_appointment({ id: a2.id });
    return /not changed anything/.test(r) && a.doctorId === "d1" && a.time === 630 && RB.status(o.ref) === "follow_up"
      && H.get_available_slots({ doctorId: held.doctorId, date: held.date }).slots.includes(held.time) && RB.state().followUps.some(f => f.name === "Sita" && /said no/.test(f.reason)); }],
  ["an unclear answer is asked again; safety still runs first during the call", () => {
    const o = { ...calls.find(c => c.name === "Kiran") }, [s] = offerCall(o), r = flow.handle(s, "hmm what");
    const [s2] = offerCall(o); flow.handle(s2, "my father has chest pain and cannot breathe");
    return /yes or no/.test(r) && RB.status(o.ref) === "calling" && s2.state === "ESCALATED"; }],
  ["no answer within the ring time: follow-up list, the held slot is freed", () => {
    const o = calls.find(c => c.name === "Kiran"); t += RB.RING_MS() + 1000; RB.tick();
    return RB.status(o.ref) === "follow_up" && /No answer/.test(RB.state().followUps.find(f => f.name === "Kiran").reason) && !db.prepare("SELECT 1 FROM holds WHERE owner=?").get(o.ref); }],
  ["staff can mark a follow-up as done; live counts add up", () => {
    const f = RB.state().followUps.find(x => x.name === "Kiran"), ok = RB.followDone(f.ref, "Asha").ok, j = RB.state().jobs[0];
    return ok && j.counts.rebooked === 1 && j.counts.followUp === 1 && j.counts.staffDone === 1 && j.counts.total === 3 && j.counts.inProgress === 0; }],
  ["no free slot anywhere in 14 days: straight to staff follow-up, no call", () => {
    const n = calls.length, d = WED; book("Maya", "+919800000021", "d3", d, 600);
    for (let i = 0; i <= 15; i++) { const x = new Date(d + "T00:00:00"); x.setDate(x.getDate() + i); H.set_leave({ doctorId: "d3", date: H.dkey(x) }); }
    const r = RB.start({ doctorId: "d3", date: d, by: "Asha" }); return r.ok && calls.length === n && r.job.items[0].status === "follow_up" && /No free slot/.test(r.job.items[0].reason); }],
  ["waitlist: a cancelled slot is held for the first waiting patient who fits, and they are called", () => {
    const x = book("Nisha", "+919800000031", "d5", WED, 600);
    RB.join({ name: "First", phone: "9800000041", doctorId: "d5" }); t += 1000; RB.join({ name: "Second", phone: "9800000042", dept: "Pediatrics" }); RB.join({ name: "Ortho", phone: "9800000043", dept: "Orthopedics" });
    const n = calls.length; H.cancel_appointment({ id: x.id });
    const c = calls[n], w = RB.waitlistView().find(v => v.name === "First");
    return calls.length === n + 1 && c.kind === "waitlist" && c.name === "First" && w.status === "offered" && w.left === 600
      && !H.get_available_slots({ doctorId: "d5", date: WED }).slots.includes(600); }],
  ["nobody else can book the held slot (no double booking), not even with a direct database insert", () => {
    const r = H.book_appointment({ name: "Walk-in", phone: "+919800000050", doctorId: "d5", date: WED, time: 600 });
    let dbRefused = false; book("Ravi", "+919800000051", "d5", WED, 630);
    try { db.prepare("INSERT INTO appointments (id,phone,name,doctorId,date,time,status) VALUES ('X1','+91','Dup','d5',?,630,'booked')").run(WED); } catch { dbRefused = true; }
    return !r.ok && dbRefused; }],
  ["after 10 minutes without a yes, the slot moves on to the next waiting patient", () => {
    const n = calls.length; t += RB.WAIT_HOLD_MS + 1000; RB.tick();
    const v = RB.waitlistView(); return calls.length === n + 1 && calls[n].name === "Second" && v.find(x => x.name === "First").status === "waiting" && v.find(x => x.name === "Second").status === "offered"; }],
  ["waitlist yes: booked into the held slot exactly once", () => {
    const o = calls.at(-1), [s] = offerCall(o), say = flow.startOfferCall(s, o), r = flow.handle(s, "1");
    const rows = db.prepare("SELECT * FROM appointments WHERE doctorId='d5' AND date=? AND time=600 AND status='booked'").all(WED);
    return /waiting list/.test(say) && /10 minutes/.test(say) && /Done\./.test(r) && rows.length === 1 && rows[0].name === "Second" && RB.waitlistView().find(x => x.name === "Second").status === "booked"; }],
  ["a late yes after the hold has passed is refused honestly, and nothing is booked", () => {
    const x = book("Omar", "+919800000061", "d5", WED, 660), n = calls.length; H.cancel_appointment({ id: x.id }); const o = calls[n];
    t += RB.WAIT_HOLD_MS + 1000; const [s] = offerCall(o); const r = flow.handle(s, "yes");
    return o.name === "First" && /no longer kept for you/.test(r) && !db.prepare("SELECT 1 FROM appointments WHERE name='First' AND status='booked'").get(); }],
  ["a slot freed on a doctor's leave day is not offered to the waitlist", () => {
    const n = calls.length; RB.join({ name: "Late", phone: "9800000071", doctorId: "d1" }); H.cancel_appointment({ id: a3.id }); return calls.length === n; }],
];
let ok = 0;
for (const [name, f] of T) { let r = false; try { r = await f(); } catch (e) { console.log("   error:", e.message); } if (r) ok++; console.log(r ? "PASS" : "FAIL", name); }
console.log(`\nRebooking and waitlist: ${ok}/${T.length}`); process.exit(ok === T.length ? 0 : 1);
