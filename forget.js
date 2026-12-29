// Two promises about old and unwanted personal data:
// 1. purgeOld: after KEEP_CALL_DAYS (default 30) the words, names and full numbers of old calls, messages and alerts are removed. Counts stay, for the impact page.
// 2. forgetPhone: a caller, after the SMS code, says "delete my data": everything saved under that number is removed at once.
// Appointments are the hospital's own record, so purgeOld leaves them alone; forgetPhone also cancels and blanks them.
import { db } from "./db.js";
import * as H from "./hospital.js";
import * as RB from "./rebook.js";

db.exec("PRAGMA secure_delete=ON");               // deleted text is overwritten in the file, not just marked as free
const GONE = "(deleted)", DAY = 864e5;
export const keepDays = () => { const v = process.env.KEEP_CALL_DAYS, n = +v; return !v || !Number.isFinite(n) || n < 0 ? 30 : n; };   // 0 = never delete automatically
let live = { handoffs: [], audit: [], reminders: [], forgot: () => {} };          // the server's copies in memory, cleaned together with the database
export const setup = x => { live = { ...live, ...x }; };
const filterIn = (list, keep) => { for (let i = list.length - 1; i >= 0; i--) if (!keep(list[i])) list.splice(i, 1); };
const all = (q, ...a) => db.prepare(q).all(...a), run = (q, ...a) => db.prepare(q).run(...a).changes;
const flush = () => { try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {} };

// An alert keeps only its times and urgency (needed for the impact page): no name, words, place or number.
function eraseAlert(h) {
  Object.assign(h, { name: GONE, reason: String(h.reason || "").replace(/:?\s*"[\s\S]*"/, ""), summary: "", transcript: [], erased: true });
  for (const k of ["patient", "problem", "callback", "callerEnd", "loc", "landmark", "family", "token", "amb", "eraseWhenClosed"]) delete h[k];
  run("UPDATE escalations SET data=? WHERE id=?", JSON.stringify(h), h.id);
}
const alerts = () => { const mem = new Map(live.handoffs.map(h => [h.id, h])); return all("SELECT data FROM escalations").map(r => JSON.parse(r.data)).map(h => mem.get(h.id) || h); };

export function purgeOld(now = Date.now(), days = keepDays()) {
  for (const h of alerts()) if (h.eraseWhenClosed && h.handled) eraseAlert(h);
  if (!days) return { calls: 0, messages: 0, alerts: 0, log: 0 };
  const cut = now - days * DAY, iso = new Date(cut).toISOString(), out = {};
  out.calls = run("UPDATE calls SET transcript='[]', notes='[]', name=?, phone=substr(phone,-4) WHERE last<? AND name IS NOT ?", GONE, cut, GONE);
  out.messages = run("UPDATE messages SET body=?, to_phone=substr(to_phone,-4), detail='' WHERE ts<? AND body<>?", GONE, iso, GONE);
  out.alerts = alerts().filter(h => h.ts < iso && !h.erased).map(eraseAlert).length;
  out.log = run("DELETE FROM audit WHERE ts<?", iso); filterIn(live.audit, a => a.ts >= iso);
  filterIn(live.reminders, r => !(r.sent && r.sendAt < cut));
  if (out.calls + out.messages + out.alerts + out.log) flush();
  return out;
}

export const upcoming = phone => H.find_appointments({ phone }).appts;
export function forgetPhone(phone) {
  const ten = String(phone || "").replace(/\D/g, "").slice(-10); if (ten.length < 10) return { ok: false };
  const has = t => String(t ?? "").replace(/[\s-]/g, "").includes(ten);
  const mine = all("SELECT * FROM appointments WHERE phone=? OR patientPhone=?", phone, phone), ids = new Set(mine.map(a => a.id)), calls = all("SELECT id,name FROM calls WHERE phone=?", phone), callIds = new Set(calls.map(c => c.id));
  const names = [...new Set([...calls, ...mine, ...all("SELECT name FROM patients WHERE phone=?", phone)].map(x => x.name).filter(n => n && n.length > 2 && n !== GONE))];
  const named = names.map(n => new RegExp(`(?<!\\p{L})${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "u"));      // "Ram" is not "Ramesh"
  const cancelled = upcoming(phone).map(a => { H.cancel_appointment({ id: a.id }); return a.id; });      // the times go back to other patients
  db.exec("BEGIN");
  try {
    for (const id of ids) { run("UPDATE appointments SET name=?, phone='', patientPhone=NULL, complaint=NULL, age=NULL, bookedBy=NULL WHERE id=?", GONE, id); run("DELETE FROM attendance WHERE appt=?", id); }
    run("DELETE FROM patients WHERE phone=?", phone); run("UPDATE patients SET family=NULL WHERE family=?", phone);
    run("DELETE FROM calls WHERE phone=?", phone); run("UPDATE payments SET phone='' WHERE phone=?", phone);
    run("UPDATE waitlist SET name=?, phone='', status='cancelled', offer=NULL WHERE phone=?", GONE, phone);
    for (const m of all("SELECT id,to_phone,body,detail FROM messages")) if (has(m.to_phone) || has(m.body) || has(m.detail) || named.some(re => re.test(m.body || ""))) run("UPDATE messages SET body=?, to_phone='', detail='' WHERE id=?", GONE, m.id);
    const logMine = a => callIds.has(a.call) || has(a.detail) || [...ids].some(id => String(a.detail).includes(`"${id}"`));
    for (const a of all("SELECT id,call,detail FROM audit")) if (logMine(a)) run("DELETE FROM audit WHERE id=?", a.id);
    filterIn(live.audit, a => !logMine({ call: a.call, detail: JSON.stringify(a.detail ?? null) }));
    for (const j of RB.jobs) { const it = j.items.filter(x => x.phone === phone); if (it.length) { for (const x of it) Object.assign(x, { name: GONE, phone: "", status: "staff_done" }); run("UPDATE rebook_jobs SET data=? WHERE id=?", JSON.stringify(j), j.id); } }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  filterIn(live.reminders, r => r.phone !== phone && !ids.has(r.apptId));
  let open = 0;                                   // an emergency that staff are still handling is never erased under them: it goes when they close it
  for (const h of alerts()) if (h.callback === phone) { if (h.handled) eraseAlert(h); else { open++; h.eraseWhenClosed = true; run("UPDATE escalations SET data=? WHERE id=?", JSON.stringify(h), h.id); } }
  live.forgot(phone, names); flush();
  return { ok: true, calls: calls.length, appointments: ids.size, cancelled: cancelled.length, open };
}
