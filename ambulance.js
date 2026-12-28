// Ambulance agency (DEMO). A HIGH emergency goes to staff AND, at the same moment, to an ambulance agency's own screen, with the live location.
// The agency, its ambulances and their movement are made up: no real ambulance service is contacted. Turn on with AMBULANCE_DEMO=1.
// All state lives on the escalation record as h.amb (saved in the database), so it carries on after a restart. The clock is passed in, so tests use a fake one.
export const enabled = (env = process.env) => env.AMBULANCE_DEMO === "1";
export const ANSWER_MS = 60000;                    // the agency has not answered after this: staff are told to call an ambulance themselves
export const FLEET = [                             // made-up ambulances: each starts this far (metres) from the patient, in this direction (degrees)
  { name: "Ambulance 1", dist: 1600, dir: 40 }, { name: "Ambulance 2", dist: 2400, dir: 170 }, { name: "Ambulance 3", dist: 3500, dir: 280 }];
const KMH = 25, ROAD = 1.4;                        // rough city speed; roads are longer than a straight line. The arrival time is only an estimate.
const SPEEDUP = () => +process.env.AMBULANCE_DEMO_SPEED || 10;   // the demo ambulance moves this many times faster than a real one
const rad = x => x * Math.PI / 180;
export const metres = (a, b) => { const dLa = rad(b.lat - a.lat), dLo = rad(b.lng - a.lng);
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.sin(dLa / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLo / 2) ** 2)); };
const from = (p, dist, dir) => ({ lat: p.lat + dist * Math.cos(rad(dir)) / 111320, lng: p.lng + dist * Math.sin(rad(dir)) / (111320 * Math.cos(rad(p.lat))) });

// States: requested -> coming -> arrived -> done. Or: declined (the agency cannot send one), cancelled (by hospital staff).
export const isActive = h => ["requested", "coming", "arrived"].includes(h.amb?.state);
const selfHarm = h => /suicid|self.?harm/i.test(h.reason || "");   // staff decide here: an ambulance nobody announced can make things worse
export const auto = h => h.urgency === "HIGH" && !selfHarm(h);
export function request(h, by, now = Date.now()) {
  if (isActive(h)) return { ok: false, reason: "An ambulance is already requested." };
  if (h.handled) return { ok: false, reason: "This emergency is already resolved." };
  h.amb = { state: "requested", at: now, by }; return { ok: true };
}
export function accept(h, all, now = Date.now()) {   // the agency sends its nearest free ambulance
  if (h.amb?.state !== "requested") return { ok: false, reason: "This request is no longer waiting." };
  const busy = new Set(all.filter(x => x !== h && ["coming", "arrived"].includes(x.amb?.state)).map(x => x.amb.vehicle)), v = FLEET.find(x => !busy.has(x.name));
  if (!v) return { ok: false, reason: "All ambulances are busy. Press \"Cannot send\" so the hospital can find another one." };
  Object.assign(h.amb, { state: "coming", vehicle: v.name, acceptedAt: now, acceptSec: Math.round((now - h.amb.at) / 1000) }); located(h, now); return { ok: true };
}
export function located(h, now = Date.now()) {       // a coming ambulance starts to move once the patient's position is known
  const a = h.amb; if (a?.state !== "coming" || a.start || !h.loc) return;
  const v = FLEET.find(x => x.name === a.vehicle); a.start = from(h.loc, v.dist, v.dir); a.startAt = now;
}
const move = (to, need) => (h, by, now = Date.now()) => {
  if (!need.includes(h.amb?.state)) return { ok: false, reason: "Not possible now: " + (status(h, now)?.label || "no ambulance was requested") };
  h.amb.state = to; h.amb[to + "At"] = now; h.amb.endedBy = by; return { ok: true };
};
export const decline = move("declined", ["requested", "coming"]);
export const arrived = move("arrived", ["coming"]);
export const done = move("done", ["arrived"]);
export const cancel = move("cancelled", ["requested", "coming"]);

export function position(h, now = Date.now()) {      // where the demo ambulance is: on the straight line to the patient's newest position
  const a = h.amb; if (!a?.start || !h.loc || !["coming", "arrived"].includes(a.state)) return null;
  const total = metres(a.start, h.loc), gone = (now - a.startAt) / 1000 * (KMH / 3.6 / ROAD) * SPEEDUP(), f = a.state === "arrived" || total < 1 ? 1 : Math.min(1, gone / total);
  return { lat: a.start.lat + (h.loc.lat - a.start.lat) * f, lng: a.start.lng + (h.loc.lng - a.start.lng) * f, left: Math.round(total * (1 - f)) };
}
export const etaMin = left => Math.max(1, Math.round(left * ROAD / 1000 / KMH * 60));   // at a real ambulance's speed
export function status(h, now = Date.now()) {
  const a = h.amb; if (!a) return null; const p = position(h, now), far = p && p.left > 50;
  const label = { requested: now - a.at > ANSWER_MS ? "The agency has not answered: call 108 or 112 now" : "Asked for an ambulance, waiting for the agency",
    coming: `${a.vehicle} is on the way${far ? `, about ${etaMin(p.left)} min` : p ? ", near the patient" : ", no live location yet"}`, arrived: `${a.vehicle} has reached the patient`,
    done: `${a.vehicle} finished: patient handed over`, declined: "The agency cannot send an ambulance: call 108 or 112 now", cancelled: "Ambulance cancelled by hospital staff" }[a.state];
  return { state: a.state, label, warn: a.state === "declined" || (a.state === "requested" && now - a.at > ANSWER_MS), active: isActive(h), pos: p, etaMin: far ? etaMin(p.left) : null, vehicle: a.vehicle || null };
}
// The agency sees only what an ambulance crew needs: no transcript, no bookings, no other calls.
export const view = (h, now = Date.now()) => ({ id: h.id, name: h.patient || h.name || "Unknown", problem: h.reason, lang: h.lang || "", at: h.amb.at,
  ...(isActive(h) ? { phone: h.callback || "", landmark: h.landmark || "", loc: h.loc || null } : {}), ...status(h, now) });   // phone and place are hidden again when it is over

// What the caller hears. Honest: "on the way" is said only after the agency has accepted.
export function callerText(h, now = Date.now()) {
  const a = h.amb, p = position(h, now); if (!a || (a.state === "cancelled" && !a.acceptedAt)) return null;   // never told about one: nothing to take back
  return { coming: `An ambulance is on the way to you.${p ? ` It should reach you in about ${etaMin(p.left)} ${etaMin(p.left) === 1 ? "minute" : "minutes"}.` : h.loc || h.landmark ? "" : " Please tell me where you are now, for example a nearby shop or temple, so it can find you."} Please keep your phone with you. If it gets worse, call 112.`,
    arrived: "The ambulance crew says they have reached you.", declined: "I am sorry, the ambulance service could not send an ambulance. Please call 112 now. Our staff are also trying to help you.",
    cancelled: "Our hospital staff have cancelled the ambulance. If you still need one, please call 112." }[a.state] || null;
}
