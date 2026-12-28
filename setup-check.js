// npm run check-setup  -> says what is set up for SMS and phone calls, and whether it works. Never prints keys or passwords.
// npm run check-setup -- --set-webhook   -> also points your Twilio number's incoming calls at PUBLIC_URL/twilio/voice (changes your Twilio number)
// Only read-only Twilio requests are made, except with --set-webhook. No SMS is sent and no call is made.
import "dotenv/config";

const mark = ok => ok === true ? "OK  " : ok === false ? "FIX " : "--  ";
export async function check(env = process.env, { fetchImpl = fetch, setWebhook = false } = {}) {
  const out = [], add = (ok, text) => out.push(mark(ok) + text), has = k => !!String(env[k] || "").trim();
  const digits = p => String(p || "").replace(/\D/g, ""), e164 = p => { const d = digits(p); return d.length === 10 ? "+91" + d : "+" + d; };
  add(has("SARVAM_API_KEY"), "SARVAM_API_KEY " + (has("SARVAM_API_KEY") ? "is set" : "is missing (speech, translation and voice will not work)"));
  add(has("STAFF_PASSWORD"), "STAFF_PASSWORD " + (has("STAFF_PASSWORD") ? "is set" : "is missing (staff pages stay locked)"));
  const staff = String(env.STAFF_CONTACTS || env.STAFF_PHONE || "").split(",").map(x => x.split(":").pop().trim()).filter(Boolean);
  add(staff.length > 0, staff.length ? `${staff.length} staff contact(s) set` : "STAFF_CONTACTS is empty (nobody gets emergency alerts by SMS or phone)");

  // ---------- SMS ----------
  const p = env.SMS_PROVIDER || "console";
  const need = { httpsms: ["HTTPSMS_KEY", "HTTPSMS_FROM"], twilio: ["TWILIO_SID", "TWILIO_TOKEN", "TWILIO_FROM"], whatsapp: ["TWILIO_SID", "TWILIO_TOKEN", "TWILIO_FROM"],
    android: ["ANDROID_SMS_URL", "ANDROID_SMS_USER", "ANDROID_SMS_PASS"], fast2sms: ["FAST2SMS_KEY"] }[p];
  if (p === "console") add(null, "SMS_PROVIDER=console: SMS are only printed in the terminal, not sent");
  else if (!need) add(false, `SMS_PROVIDER=${p} is not a known provider`);
  else { const miss = need.filter(k => !has(k)); add(!miss.length, `SMS_PROVIDER=${p}` + (miss.length ? `: missing ${miss.join(", ")}` : ": settings present")); }
  // ---------- Twilio (phone calls, and SMS when SMS_PROVIDER=twilio) ----------
  const tw = ["TWILIO_SID", "TWILIO_TOKEN", "TWILIO_FROM"].filter(k => !has(k));
  if (tw.length) { add(null, `Phone calls are off: missing ${tw.join(", ")}`); return out; }
  const sid = env.TWILIO_SID, auth = "Basic " + Buffer.from(`${sid}:${env.TWILIO_TOKEN}`).toString("base64"), API = `https://api.twilio.com/2010-04-01/Accounts/${sid}`;
  const get = async path => { const r = await fetchImpl(API + path, { headers: { Authorization: auth }, signal: AbortSignal.timeout(10000) }); return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) }; };
  let acct;
  try { acct = await get(".json"); } catch (e) { add(false, "Cannot reach Twilio: " + e.message); return out; }
  if (!acct.ok) { add(false, `Twilio refused TWILIO_SID / TWILIO_TOKEN (HTTP ${acct.status})`); return out; }
  add(acct.j.status === "active", `Twilio account is ${acct.j.status}, type ${acct.j.type}`);
  if (acct.j.type === "Trial") {
    add(false, "Trial account: JanMitra's phone calls cannot run on it (Twilio's trial blocks your own webhook, recording and staff dialling), and neither can our SMS text. Upgrade for phone calls, or leave the Twilio settings empty.");
    if (p === "twilio") add(false, "SMS_PROVIDER=twilio on a trial account: our SMS text will not be sent. Switch SMS_PROVIDER to httpsms, or upgrade Twilio.");
    const v = await get("/OutgoingCallerIds.json?PageSize=50"), ok = new Set((v.j.outgoing_caller_ids || []).map(x => digits(x.phone_number)));
    for (const s of staff) add(ok.has(digits(e164(s))), `Staff number …${digits(s).slice(-4)} ${ok.has(digits(e164(s))) ? "is verified" : "is NOT verified in Twilio: it cannot be called on a trial"}`);
  }
  const num = await get("/IncomingPhoneNumbers.json?PhoneNumber=" + encodeURIComponent(e164(env.TWILIO_FROM))), n = (num.j.incoming_phone_numbers || [])[0];
  if (!n) { add(false, "TWILIO_FROM is not a phone number in this Twilio account"); return out; }
  add(!!n.capabilities?.voice, "TWILIO_FROM is your Twilio number" + (n.capabilities?.voice ? " and can make calls" : " but has no voice capability"));
  if (/^\+91/.test(n.phone_number)) add(false, "Twilio's India guide says calls to India can only come from international (non-Indian) numbers");

  if (!has("PUBLIC_URL")) { add(false, "PUBLIC_URL is missing: Twilio cannot reach your server (run ngrok http 3000 and put the https address here)"); return out; }
  const base = env.PUBLIC_URL.replace(/\/$/, ""), want = base + "/twilio/voice";
  add(/^https:\/\//.test(base), "PUBLIC_URL " + (/^https:\/\//.test(base) ? "uses https" : "should start with https://"));
  try { const r = await fetchImpl(base + "/", { signal: AbortSignal.timeout(10000) }); add(r.ok, r.ok ? "PUBLIC_URL reaches the server" : `PUBLIC_URL answered HTTP ${r.status} (is the server running? is ngrok pointing at port ${env.PORT || 3000}?)`); }
  catch (e) { add(false, "PUBLIC_URL cannot be reached (start the server and ngrok): " + e.message); }
  if (n.voice_url === want && (n.voice_method || "POST").toUpperCase() === "POST") add(true, "Incoming calls on your Twilio number go to " + want);
  else if (setWebhook) {
    const r = await fetchImpl(`${API}/IncomingPhoneNumbers/${n.sid}.json`, { method: "POST", headers: { Authorization: auth }, signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ VoiceUrl: want, VoiceMethod: "POST", StatusCallback: base + "/twilio/status", StatusCallbackMethod: "POST" }) });
    add(r.ok, r.ok ? "Set your Twilio number's incoming calls to " + want : `Could not update the Twilio number (HTTP ${r.status})`);
  } else add(false, `Incoming calls on your Twilio number go to ${n.voice_url || "(nothing)"}, not ${want}. Run: npm run check-setup -- --set-webhook`);
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const lines = await check(process.env, { setWebhook: process.argv.includes("--set-webhook") });
  console.log("\nJanMitra setup check (no keys are printed)\n" + lines.join("\n") + "\n");
  console.log("Then test for real: log in at /login.html, open /api/test-sms?to=<your number> for an SMS, and use 📞 Call me on /supervisor.html for a call.");
}
