// Privacy rules for personal details (PII). The terminal never shows a full phone number, a name or what a caller said.
// LOG_PRIVATE=1 in .env shows everything again, only for finding a bug on your own computer.
const show = () => process.env.LOG_PRIVATE === "1";
export const maskPhone = p => show() ? String(p) : "******" + String(p ?? "").replace(/\D/g, "").slice(-4);
export const hideWords = t => { const n = String(t ?? "").trim().split(/\s+/).filter(Boolean).length; return show() ? String(t ?? "") : `(hidden, ${n} word${n === 1 ? "" : "s"})`; };
export const hideQuotes = t => show() ? String(t ?? "") : String(t ?? "").replace(/:?\s*"[\s\S]*"/, "");           // alert reasons end with the caller's own words in quotes
export const hideNumbers = t => show() ? String(t ?? "") : String(t ?? "").replace(/(?<![\w.])\+?\d[\d -]{8,14}\d(?!\w)/g, m => maskPhone(m));   // phone numbers inside a gateway's error text
// The staff page: phone numbers anywhere inside a record are cut to the last 4 digits, whatever LOG_PRIVATE says.
export const maskDeep = v => typeof v === "string" ? v.replace(/(?<![\w.])\+?\d{10,15}(?!\w)/g, m => "…" + m.slice(-4)) : Array.isArray(v) ? v.map(maskDeep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x)])) : v;
const STAFF_SEES = ["id", "call", "ts", "name", "lang", "urgency", "reason", "summary", "transcript", "family", "landmark", "loc", "alertSec", "handled", "handledAt", "resolvedBy", "acceptedAt", "acceptedBy"];
export const staffView = h => ({ ...maskDeep(Object.fromEntries(STAFF_SEES.filter(k => h[k] !== undefined).map(k => [k, h[k]]))), hasLink: !!h.token });   // never the full phone or the secret key of the location link
// The call log (audit) in the terminal: only these harmless fields are printed. Anything new stays hidden until it is added here.
const SAFE = ["from", "to", "ok", "urgency", "reason", "status", "appt", "appts", "handoff", "kind", "rule", "sure", "late", "menu", "choice", "doctor", "why", "topic", "round", "sec", "acc", "vehicle", "via", "ms", "intent", "doctorId", "date", "time"];
export function auditLine(type, detail) {
  if (show()) return JSON.stringify(detail);
  const d = { ...(detail?.args || {}), ...(detail || {}) }, out = {};
  for (const k of SAFE) if (d[k] !== undefined && typeof d[k] !== "object" || Array.isArray(d[k]) && k === "appts") out[k] = k === "reason" ? hideQuotes(d[k]) : d[k];
  if (type !== "state") { delete out.to; delete out.from; }       // elsewhere "to" is a person or a phone
  return JSON.stringify(out);
}
