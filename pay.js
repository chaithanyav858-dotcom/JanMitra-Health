// Payment option: at the end of a booking call the caller chooses "pay now by UPI" or "pay at the hospital".
// Pay now -> an SMS with a payment page (UPI button + QR), the hospital's UPI ID, and *99# for keypad phones.
// There is no payment gateway: a UPI payment goes straight to the hospital's account, so the app cannot see whether money arrived.
// "I have paid" is only a claim; staff check the account and press "Mark paid" on the doctor's list.
// UPI_ID in .env turns it on. PAYMENT_DEMO=1 shows the same steps with no UPI ID and no real money.
import { randomBytes } from "node:crypto";
import { db } from "./db.js";
import * as H from "./hospital.js";

const upi = () => { const u = String(process.env.UPI_ID || "").trim(); return /^[\w.-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i.test(u) ? u : null; };
export const demo = () => String(process.env.PAYMENT_DEMO || "").trim() === "1";
export const enabled = () => demo() || !!upi();
export const UI = {
  title: "Consultation fee", bill: "Your bill", total: "Total", free: "Free with an Ayushman or BPL card. Please bring the card to the hospital.", how: "How would you like to pay?",
  mUpi: "UPI app on this phone", mScan: "Scan a QR code", mKeypad: "Keypad phone, no internet", mHospital: "Pay at the hospital",
  pay: "Pay with UPI app", scan: "Scan this code with any UPI app.", id: "UPI ID", copy: "Copy", copied: "Copied",
  k1: "Dial this code on your phone:", k2: "Choose Send Money, then UPI ID.", k3: "Enter the hospital's UPI ID and the amount.", k4: "Enter your UPI PIN on your own phone only.",
  hosp: "Pay by cash or UPI at the registration counter. Your appointment is safe.", choose: "I will pay at the hospital", later: "You chose to pay at the hospital. You can still pay here before your visit.",
  waiting: "Waiting for payment", paid: "I have paid", ref: "UPI reference number (optional)",
  thanks: "Thank you. The hospital staff are checking your payment. This page updates by itself.", done: "Your payment is confirmed. Thank you.", receipt: "Receipt", date: "Paid on", print: "Save or print receipt",
  closed: "This appointment is no longer booked. Please do not pay.", safe: "Never share your UPI PIN or OTP with anyone.", listen: "Listen" };
export const speech = v => `Your consultation fee is ${v.amount} rupees. You can pay with a UPI app, scan the code, use a keypad phone, or pay at the hospital counter. Never share your UPI PIN with anyone.`;

export const due = ids => (ids || []).map(id => H.get_appointment({ id })).filter(a => a && a.status === "booked" && !["paid", "claimed", "demo_paid"].includes(a.pay));
export const setPay = (ids, pay) => { for (const a of due(ids)) db.prepare("UPDATE appointments SET pay=? WHERE id=?").run(pay, a.id); };
export function request(ids, phone, lang) {
  const token = randomBytes(16).toString("hex"), list = due(ids).map(a => a.id);
  db.prepare("INSERT INTO payments (token,appts,phone,lang,created) VALUES (?,?,?,?,?)").run(token, JSON.stringify(list), phone, lang || "en-IN", Date.now());
  setPay(list, "link_sent"); return token;
}
const row = token => db.prepare("SELECT * FROM payments WHERE token=?").get(String(token || ""));
export function view(token) {                      // what the payment page shows: no patient name or phone number
  const p = row(token); if (!p) return null;
  const appts = JSON.parse(p.appts).map(id => H.get_appointment({ id })).filter(a => a && a.status === "booked"), left = due(appts.map(a => a.id)), amount = H.FEE * (left.length || appts.length);
  const state = !appts.length ? "closed" : left.length ? "open" : appts.every(a => /paid/.test(a.pay)) ? "paid" : "claimed", id = upi();
  const link = id && !demo() ? "upi://pay?" + [["pa", id], ["pn", process.env.UPI_NAME || "JanMitra Health"], ["am", amount.toFixed(2)], ["cu", "INR"], ["tn", "Appointment " + appts.map(a => a.id).join(" ")]].map(([k, v]) => k + "=" + encodeURIComponent(v).replace(/%40/g, "@")).join("&") : null;
  return { state, demo: demo(), amount, lang: p.lang, upiId: demo() ? null : id, upi: state === "open" ? link : null, fee: H.FEE, later: state === "open" && left.every(a => a.pay === "hospital"), receipt: state === "paid" ? p.receipt : null, paidAt: state === "paid" ? p.paidAt : null, appts: appts.map(a => ({ id: a.id, doctor: H.doctors.find(d => d.id === a.doctorId)?.name, dept: H.doctors.find(d => d.id === a.doctorId)?.dept, date: H.fmtDate(a.date), time: H.fmtTime(a.time) })) };
}
export function claim(token, ref) {
  const v = view(token); if (!v || v.state !== "open") return { ok: false, error: "This payment is not open." };
  const ids = v.appts.map(a => a.id); setPay(ids, v.demo ? "demo_paid" : "claimed");
  db.prepare("UPDATE payments SET ref=? WHERE token=?").run(String(ref || "").replace(/\W/g, "").slice(0, 30), token); return { ok: true, demo: v.demo, appts: ids };
}
export function later(token) { const v = view(token); if (v?.state !== "open") return false; setPay(v.appts.map(a => a.id), "hospital"); return true; }   // chosen on the page: can still pay there afterwards
export const refs = () => Object.fromEntries(db.prepare("SELECT appts,ref FROM payments WHERE ref<>'' ORDER BY created").all().flatMap(p => JSON.parse(p.appts).map(id => [id, p.ref])));   // for staff, to find the payment in the UPI account
export function newReceipts() {                    // give every fully paid bill a receipt number, once; returns the ones to send by SMS
  const out = [];
  for (const p of db.prepare("SELECT * FROM payments WHERE receipt IS NULL ORDER BY created DESC").all()) {
    if (view(p.token).state !== "paid") continue;
    const old = db.prepare("SELECT receipt,paidAt FROM payments WHERE appts=? AND receipt IS NOT NULL").get(p.appts);   // the same bill sent twice: same receipt, no second SMS
    const no = old?.receipt || "JM-" + H.dkey(new Date()).replace(/-/g, "") + "-" + randomBytes(3).toString("hex").toUpperCase();
    db.prepare("UPDATE payments SET receipt=?, paidAt=? WHERE token=?").run(no, old?.paidAt || Date.now(), p.token);
    if (!old) out.push({ token: p.token, phone: p.phone, lang: p.lang });
  }
  return out;
}
export async function receiptSms(token, T) {
  const v = view(token); return `${v.demo ? "DEMO, no real money. " : ""}${await T(`JanMitra Health: we have received your payment of ${v.amount} rupees. Thank you.`)} ${await T("Receipt")}: ${v.receipt}. ID: ${v.appts.map(a => a.id).join(", ")}.`;
}
export const markPaid = id => !!due([id]).length || H.get_appointment({ id })?.pay === "claimed" ? (db.prepare("UPDATE appointments SET pay='paid' WHERE id=?").run(id), true) : false;

// T translates a sentence; links, UPI IDs and codes stay exactly as they are
export async function smsBody(token, link, T) {
  const v = view(token), ids = v.appts.map(a => a.id).join(", "), a = await T(`JanMitra Health: your consultation fee is ${v.amount} rupees. You can also pay at the hospital counter.`);
  if (v.demo) return `DEMO, no real money. ${a} ID: ${ids}.${link ? " " + link : ""}`;
  const [k, safe] = await Promise.all([T("Keypad phone: dial this code, choose Send Money, then enter the UPI ID."), T(UI.safe)]), ivr = String(process.env.UPI_123PAY_NUMBER || "").trim();
  return `${a} ID: ${ids}.${link ? " " + link : ""} UPI: ${v.upiId}. ${k} *99#${ivr ? " / UPI 123PAY " + ivr : ""}. ${safe}`;
}
