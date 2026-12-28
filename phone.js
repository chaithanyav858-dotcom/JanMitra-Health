// Real phone calls through Twilio (Stage 6). The simple version: play the prompt, record the answer, speech-to-text,
// the same conversation function as the browser (server.js converse), play the reply.
// Nothing here talks to the network directly: server.js passes in fetch, the conversation and the voice, so tests use fakes.
// Twilio docs used: TwiML <Gather> <Record> <Play> <Dial> <Number url>, webhook security (X-Twilio-Signature), Recording and Call REST resources.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const API = "https://api.twilio.com/2010-04-01";
export const configured = (env = process.env) => !!(env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM && env.PUBLIC_URL);
const xml = s => String(s ?? "").replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
const R = body => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

// ---------- Webhook signature: HMAC-SHA1 (key = Auth Token) of the full URL + every POST parameter, sorted by name, as name+value; base64 ----------
export function signature(token, url, params = {}) {
  const data = Object.keys(params).sort().reduce((a, k) => a + (Array.isArray(params[k]) ? [...new Set(params[k])].sort().map(v => k + v).join("") : k + params[k]), url);
  return createHmac("sha1", token).update(Buffer.from(data, "utf-8")).digest("base64");
}
const noPort = u => u.replace(/^(https?:\/\/[^/:?#]+):\d+/i, "$1");
const withPort = u => /^(https?:\/\/[^/:?#]+):\d+/i.test(u) ? u : u.replace(/^(https?):\/\/([^/?#]+)/i, (m, p, h) => `${p}://${h}:${/^https$/i.test(p) ? 443 : 80}`);
export function validSignature(token, header, url, params) {     // Twilio may sign the URL with or without the port: accept either
  if (!token || !header) return false;
  const h = Buffer.from(String(header));
  return [noPort(url), withPort(url)].some(u => { const e = Buffer.from(signature(token, u, params)); return e.length === h.length && timingSafeEqual(e, h); });
}

// ---------- Short-lived audio links: random id, gone after AUDIO_MS. The voice may still be in the making (a promise). ----------
export const AUDIO_MS = 10 * 60000;
export function audioStore(now = () => Date.now()) {
  const m = new Map();
  return {
    put(p) { const id = randomBytes(16).toString("hex"); m.set(id, { p: Promise.resolve(p), exp: now() + AUDIO_MS }); Promise.resolve(p).catch(() => {}); return id; },
    get(id) { const v = m.get(id); if (!v) return null; if (v.exp < now()) { m.delete(id); return null; } return v.p; },
    sweep() { for (const [k, v] of m) if (v.exp < now()) m.delete(k); }, size: () => m.size,
  };
}

export const NO_STAFF = "I could not connect you to a staff member on this line. They have been alerted by message and will call you back. If a life is in danger, call 112 now.";
export const CONNECTING = "I am now calling our hospital staff for you. Please stay on the line.";
export const KEYS = /^[0-9#*]$/;

// d = { env, fetch, converse(s, body), start(s) -> first prompt, session(sid), newCall(phone, callSid, dir), voice(clip) -> Promise<base64 wav>,
//       say(s, en) -> reply, contacts(), summary(s), accept(s, name) -> {ok, by?}, finish(s), log(event, data) }
export function createPhone(d) {
  const env = d.env || process.env, store = d.store || audioStore(), fetch = d.fetch || globalThis.fetch, log = d.log || (() => {});
  const base = () => String(env.PUBLIC_URL || "").replace(/\/$/, "");
  const link = (path, q) => base() + path + (q ? "?" + new URLSearchParams(q) : "");
  const auth = () => "Basic " + Buffer.from(env.TWILIO_API_KEY && env.TWILIO_API_SECRET ? `${env.TWILIO_API_KEY}:${env.TWILIO_API_SECRET}` : `${env.TWILIO_SID}:${env.TWILIO_TOKEN}`).toString("base64");
  const clipsOf = o => !o ? [] : o.clips ? o.clips : o.text ? [{ text: o.text, lang: o.lang || "en-IN", audio: o.audio }] : [];
  const plays = o => clipsOf(o).map(c => `<Play>${xml(link(`/twilio/audio/${store.put(c.audio ? c.audio : d.voice(c))}.wav`))}</Play>`).join("");
  const listen = (s, beep = true) =>                                  // keys during the prompt go to /key; afterwards the answer is recorded
    `<Record action="${xml(link("/twilio/heard", { sid: s.id }))}" method="POST" timeout="3" maxLength="30" playBeep="${beep}" trim="trim-silence"/>` +
    `<Redirect method="POST">${xml(link("/twilio/heard", { sid: s.id, silent: 1 }))}</Redirect>`;   // in case Twilio skips the action for an empty recording
  const prompt = (s, o) => `<Gather input="dtmf" numDigits="1" timeout="1" finishOnKey="*" action="${xml(link("/twilio/key", { sid: s.id }))}" method="POST">${plays(o)}</Gather>` + listen(s);
  const dialTo = (s, i, pre = "") => { const c = d.contacts()[i];
    return R(pre + `<Dial action="${xml(link("/twilio/dialed", { sid: s.id, i }))}" method="POST" timeout="20"><Number url="${xml(link("/twilio/screen", { sid: s.id, i }))}" method="POST">${xml(c.phone)}</Number></Dial>`); };

  async function speak(s, o) {                                       // TwiML for one AI turn
    if (o?.error) o = { text: o.status === 429 ? "Please wait a moment, then speak again." : "Sorry, something went wrong. Please say that again.", lang: "en-IN" };
    if (s.done) { d.finish(s); return R(plays(o) + "<Hangup/>"); }
    const h = s.handoff;
    if (s.takeover) {                                                // a staff member is talking: play what they said, keep listening
      const q = d.pending?.(s); return R((q ? plays(q) : "") + listen(s, false));
    }
    if (s.state === "ESCALATED" && h && !s.dial && !h.acceptedAt && !h.handled && d.contacts().length) {
      if (s.escSeen) {                                               // the emergency reply (and the "where are you" answer) has been given: now call staff
        s.dial = { i: 0, accepted: false }; log("phone_dial_staff", { call: s.id, to: d.contacts()[0].name });
        return dialTo(s, 0, plays(o) + plays(await d.say(s, CONNECTING)));
      }
      s.escSeen = true;
    }
    if (o?.wait) return R(listen(s, false));                          // waiting for staff: listen quietly
    return R(prompt(s, o));
  }
  const live = q => { const s = d.session(q.sid); return s && s.channel === "phone" ? s : null; };
  const gone = R("<Hangup/>");

  async function recording(p) {                                      // download the answer, then delete it from Twilio at once
    const url = String(p.RecordingUrl || ""), rsid = p.RecordingSid || (url.match(/Recordings\/(RE\w+)/) || [])[1];
    let b64 = null;
    if (url && +(p.RecordingDuration || 0) >= 1 && !KEYS.test(p.Digits || "")) {
      for (let i = 0; i < 5 && !b64; i++) {                          // the media can take a moment to be ready
        const r = await fetch(url + ".wav", { headers: { Authorization: auth() } });
        if (r.ok) b64 = Buffer.from(await r.arrayBuffer()).toString("base64"); else if (r.status !== 404) break; else await new Promise(x => setTimeout(x, 400));
      }
    }
    if (rsid) fetch(`${API}/Accounts/${env.TWILIO_SID}/Recordings/${rsid}.json`, { method: "DELETE", headers: { Authorization: auth() } })
      .then(r => log("recording_deleted", { sid: rsid, status: r.status })).catch(e => log("recording_delete_failed", { sid: rsid, error: e.message }));
    return b64;
  }

  return {
    store,
    verify: (header, url, params) => validSignature(env.TWILIO_TOKEN, header, url, params),
    url: path => base() + path,                                       // the URL Twilio signed (PUBLIC_URL + path and query)
    async voice(p, q = {}) {                                          // a call starts (incoming, or one of our calls answered: "Call me", rebooking offers)
      const out = p.Direction === "outbound-api";
      const s = d.newCall(out ? p.To : p.From, p.CallSid, out ? "outbound" : "inbound");
      return speak(s, await d.start(s, q.out ? String(q.out) : null));
    },
    async key(q, p) {                                                // a key pressed during the prompt: 1, 2, 0 (repeat), # (emergency)...
      const s = live(q); if (!s) return gone;
      const k = String(p.Digits || "");
      return speak(s, await d.converse(s, k === "#" ? { text: "#" } : k ? { text: k } : { silent: true }));
    },
    async heard(q, p) {                                              // the recorded answer (or a key that ended the recording, or silence)
      const s = live(q); if (!s) return gone;
      if (p.Digits === "hangup") { await recording(p); d.finish(s); return gone; }
      const b64 = q.silent ? null : await recording(p);
      const k = KEYS.test(p.Digits || "") ? p.Digits : "";
      return speak(s, await d.converse(s, k ? { text: k } : b64 ? { audio: b64, mime: "audio/wav" } : { silent: true }));
    },
    screen(q) {                                                      // a staff member answered: read the summary, connect only after they press 1
      const s = live(q), c = s && d.contacts()[+q.i]; if (!c) return gone;
      const msg = `${d.summary(s)} Press 1 to talk to the caller now.`;
      return R(`<Gather input="dtmf" numDigits="1" timeout="8" action="${xml(link("/twilio/screened", { sid: s.id, i: q.i }))}" method="POST"><Say>${xml(msg)}</Say><Say>${xml(msg)}</Say></Gather><Say>Not connected. Goodbye.</Say><Hangup/>`);
    },
    screened(q, p) {
      const s = live(q), c = s && d.contacts()[+q.i]; if (!c || p.Digits !== "1") return gone;
      const r = d.accept(s, c.name);
      if (!r.ok && r.by !== c.name) return R(`<Say>${xml("Already taken: " + (r.reason || "someone else accepted") + ".")}</Say><Hangup/>`);
      s.dial.accepted = true; log("phone_staff_connected", { call: s.id, to: c.name });
      return R("<Say>Connecting you to the caller.</Say>");          // an empty answer here connects the two calls
    },
    async dialed(q, p) {                                             // the staff leg ended (no answer, busy, declined, or the talk is over)
      const s = live(q); if (!s) return gone;
      if (s.dial?.accepted) { d.finish(s); return gone; }
      const next = +q.i + 1, h = s.handoff; log("phone_dial_result", { call: s.id, i: +q.i, status: p.DialCallStatus });
      if (next < d.contacts().length && !h?.acceptedAt) return dialTo(s, next);
      s.dial.done = true;                                            // nobody accepted on the phone: back to the caller
      return R(prompt(s, await d.say(s, h?.acceptedAt ? `${h.acceptedBy} from our hospital has accepted your call and will call you back now.` : NO_STAFF)));
    },
    status(p) { const s = Object.values(d.sessions?.() || {}).find(x => x.callSid === p.CallSid); if (s && /completed|failed|busy|no-answer|canceled/.test(p.CallStatus || "")) d.finish(s); },
    async callMe(to, out) {                                          // staff "Call me" button (and offer calls, with out = the outbound call id): Twilio rings this phone
      if (!configured(env)) return { ok: false, error: "Phone calls are not set up: add TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM and PUBLIC_URL to .env" };
      const r = await fetch(`${API}/Accounts/${env.TWILIO_SID}/Calls.json`, { method: "POST", headers: { Authorization: auth() },
        body: new URLSearchParams({ To: to, From: env.TWILIO_FROM, Url: link("/twilio/voice", out ? { out } : null), Method: "POST" }) });
      const j = await r.json().catch(() => ({}));
      return r.ok ? { ok: true, sid: j.sid } : { ok: false, error: `Twilio ${r.status}: ${j.message || ""}` };
    },
  };
}
