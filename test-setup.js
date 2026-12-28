// Run: npm.cmd test -> setup checker (fake Twilio; no keys are printed, nothing is changed without --set-webhook)
const { check } = await import("./setup-check.js");
const base = { SARVAM_API_KEY: "sk_secret_1", STAFF_PASSWORD: "pw_secret", STAFF_CONTACTS: "Asha:9800000001,Ravi:9800000002", SMS_PROVIDER: "twilio",
  TWILIO_SID: "AC0001", TWILIO_TOKEN: "tok_secret", TWILIO_FROM: "+15005550006", PUBLIC_URL: "https://jm.example.app" };
function fake({ type = "Trial", verified = ["+919800000001"], voiceUrl = "https://old.example/x" } = {}) {
  const calls = [];
  const f = async (url, o = {}) => { calls.push({ url, method: o.method || "GET" }); const j = x => ({ ok: true, status: 200, json: async () => x });
    if (url.endsWith("/AC0001.json")) return j({ status: "active", type });
    if (url.includes("/OutgoingCallerIds.json")) return j({ outgoing_caller_ids: verified.map(p => ({ phone_number: p })) });
    if (url.includes("/IncomingPhoneNumbers.json?")) return j({ incoming_phone_numbers: [{ sid: "PN1", phone_number: "+15005550006", capabilities: { voice: true }, voice_url: voiceUrl, voice_method: "POST" }] });
    if (url.includes("/IncomingPhoneNumbers/PN1.json")) return j({});
    return j({}); };
  return { f, calls };
}
const T = [
  ["never prints keys or passwords", async () => { const { f } = fake(); const s = (await check(base, { fetchImpl: f })).join("\n"); return !/sk_secret_1|pw_secret|tok_secret/.test(s); }],
  ["trial: warns that our SMS text cannot go through Twilio, and finds unverified staff numbers", async () => { const { f } = fake(); const s = (await check(base, { fetchImpl: f })).join("\n");
    return /FIX SMS_PROVIDER=twilio on a trial/.test(s) && /OK  Staff number …0001 is verified/.test(s) && /FIX Staff number …0002 is NOT verified/.test(s); }],
  ["a wrong webhook is reported, and nothing is changed without --set-webhook", async () => { const { f, calls } = fake(); const s = (await check(base, { fetchImpl: f })).join("\n");
    return /--set-webhook/.test(s) && !calls.some(c => c.method === "POST"); }],
  ["--set-webhook points the number at PUBLIC_URL/twilio/voice", async () => { const { f, calls } = fake(); const s = (await check(base, { fetchImpl: f, setWebhook: true })).join("\n");
    return calls.some(c => c.method === "POST" && /IncomingPhoneNumbers\/PN1\.json$/.test(c.url)) && /OK  Set your Twilio number's incoming calls to https:\/\/jm\.example\.app\/twilio\/voice/.test(s); }],
  ["a correct webhook on a full account passes", async () => { const { f } = fake({ type: "Full", voiceUrl: "https://jm.example.app/twilio/voice" }); const s = (await check({ ...base, SMS_PROVIDER: "httpsms", HTTPSMS_KEY: "k", HTTPSMS_FROM: "9" }, { fetchImpl: f })).join("\n");
    return /OK  Incoming calls on your Twilio number go to/.test(s) && !/FIX/.test(s); }],
  ["without Twilio settings, phone calls are reported off and Twilio is not contacted", async () => { const { f, calls } = fake(); const s = (await check({ SMS_PROVIDER: "console" }, { fetchImpl: f })).join("\n");
    return /Phone calls are off/.test(s) && /only printed in the terminal/.test(s) && calls.length === 0; }],
];
let ok = 0;
for (const [name, fn] of T) { let r = false; try { r = await fn(); } catch (e) { console.log("   error:", e.message); } if (r) ok++; console.log(r ? "PASS" : "FAIL", name); }
console.log(`\nSetup checker: ${ok}/${T.length}`); process.exit(ok === T.length ? 0 : 1);
