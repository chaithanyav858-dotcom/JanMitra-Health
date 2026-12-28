// Safe escalation: an ordered list of staff contacts is alerted until ONE person accepts.
//   MEDIUM: the first contact; if nobody accepts in STEP seconds, the next, and so on. After the list, everyone, again and again.
//   HIGH:   everyone at once, repeated every STEP seconds until someone accepts.
// All state lives on the escalation record (saved in the database), so an unaccepted escalation carries on after a restart.
// send() and the clock are passed in, so tests use fakes.
import { randomBytes } from "node:crypto";

export const STEP_MS = () => (+process.env.ESC_STEP_SECONDS || 60) * 1000;   // one SMS reminder round a minute (SMS gateways have hourly limits)
export const MAX_ROUNDS = () => +process.env.ESC_MAX_ROUNDS || 5;             // about 5 minutes of reminders, then the page shows "no one accepted"
export const TELL_CALLER_MS = 60000;                                          // nobody accepted after a minute: say so honestly

// STAFF_CONTACTS="Asha:9876543210,Ravi:9876500000" (in order). Falls back to STAFF_PHONE (numbers only).
export function contacts(env = process.env) {
  const raw = (env.STAFF_CONTACTS || "").trim() ? env.STAFF_CONTACTS : (env.STAFF_PHONE || "");
  return raw.split(",").map(x => x.trim()).filter(Boolean).map((x, i) => {
    const [a, b] = x.includes(":") ? x.split(":") : [null, x];
    return { name: (a || `Staff ${i + 1}`).trim(), phone: b.trim() };
  });
}

export function open(h, list, now = Date.now()) {    // a new escalation: secret keys for each contact's accept link
  if (h.esc) return h;
  h.esc = { round: 0, next: 0, nextAt: now, sent: [], keys: list.map(() => randomBytes(9).toString("hex")), contacts: list.map(c => c.name) };
  return h;
}
export function upgrade(h, list, now = Date.now()) {  // the caller asked for a person, then an emergency came up: start again as HIGH, everyone is alerted at once
  Object.assign(h, { urgency: "HIGH", ts: new Date(now).toISOString(), upgraded: true, handled: false }); for (const k of ["esc", "acceptedAt", "acceptedBy", "acceptSec", "toldAccepted", "toldWaiting"]) delete h[k];
  return open(h, list, now);
}
export const isOpen = h => !!h.esc && !h.acceptedAt && !h.handled;

// Sends the alerts that are due. Returns the contacts alerted this time (empty when nothing was due).
export async function tick(h, list, send, now = Date.now()) {
  if (!isOpen(h) || now < h.esc.nextAt || h.esc.round >= MAX_ROUNDS() || !list.length) return [];
  const e = h.esc, all = h.urgency === "HIGH" || e.next >= list.length;
  const idx = all ? list.map((_, i) => i) : [e.next];
  e.round++; e.nextAt = now + STEP_MS(); if (!all) e.next++;
  for (const i of idx) {
    let status = "failed"; try { status = await send(list[i], h, e.keys[i] || "", e.round); } catch {}
    e.sent.push({ at: now, to: list[i].name, round: e.round, status });
  }
  return idx.map(i => list[i]);
}

export function accept(h, by, now = Date.now()) {    // only one person can accept
  if (h.handled) return { ok: false, reason: "already resolved" };
  if (h.acceptedAt) return { ok: false, reason: `already accepted by ${h.acceptedBy}`, by: h.acceptedBy };
  h.acceptedBy = String(by || "Staff").slice(0, 40); h.acceptedAt = new Date(now).toISOString();
  h.acceptSec = Math.round((now - Date.parse(h.ts)) / 1000);
  return { ok: true };
}
export function resolve(h, by, now = Date.now()) {
  if (!h.acceptedAt) accept(h, by, now);
  if (h.handled) return { ok: false, reason: "already resolved" };
  h.handled = true; h.handledAt = new Date(now).toISOString(); h.resolvedBy = String(by || h.acceptedBy || "Staff").slice(0, 40);
  return { ok: true };
}
export const keyOwner = (h, k, list) => { const i = (h.esc?.keys || []).indexOf(k); return i >= 0 && k ? (list[i]?.name || h.esc.contacts[i] || "Staff") : null; };

export function status(h, now = Date.now()) {
  if (h.handled) return { state: "resolved", label: `Resolved by ${h.resolvedBy || h.acceptedBy || "staff"}` };
  if (h.acceptedAt) return { state: "accepted", label: `Accepted by ${h.acceptedBy} after ${h.acceptSec} s` };
  if (!h.esc) return { state: "new", label: "New" };
  if (h.esc.round >= MAX_ROUNDS()) return { state: "unaccepted", label: "No one has accepted: call staff by phone" };
  return { state: "alerting", label: `Alerting (round ${h.esc.round})`, nextInSec: Math.max(0, Math.ceil((h.esc.nextAt - now) / 1000)) };
}

// The short card staff see first: who, what, what is done, what is needed, where.
export function card(h) {
  const done = ["Caller told staff were alerted and to call 112 if a life is in danger"];
  if (h.family) done.push(`Family informed (${h.family})`);
  if (h.loc) done.push("Live location shared"); else if (h.landmark) done.push("Caller said where they are");
  return { patient: h.patient || h.name, caller: h.callerEnd ? "phone ending " + h.callerEnd : "unknown", language: h.lang || "", problem: h.problem || h.reason,
    urgency: h.urgency, done, needed: h.urgency === "HIGH" ? "Call the caller back now and send help to the location" : "Call the caller back",
    location: h.landmark || (h.loc ? `${h.loc.lat.toFixed(5)}, ${h.loc.lng.toFixed(5)} (±${h.loc.acc} m)` : "not shared") };
}
export const smsText = (h, c, link) => {
  const k = card(h);
  return `JanMitra ${k.urgency} ALERT for ${c.name}. ${k.patient}, ${k.language}. Problem: ${String(k.problem).slice(0, 70)}. Needed: ${k.needed}. Location: ${String(k.location).slice(0, 60)}. Tap to accept: ${link}`;
};

// What the caller hears while waiting (honest: never says a call is being connected when it is not)
export function callerUpdate(h, now = Date.now()) {
  if (h.acceptedAt && !h.toldAccepted) { h.toldAccepted = true; return `${h.acceptedBy} from our staff has your details and will call you back now. If a life is in danger, call 112.`; }
  if (!h.acceptedAt && now - Date.parse(h.ts) > TELL_CALLER_MS && now - (h.toldWaiting || 0) > TELL_CALLER_MS) {
    h.toldWaiting = now; return "I am sorry, no staff member has answered yet. We are still trying. If a life is in danger, please call 112 now.";
  }
  return null;
}
