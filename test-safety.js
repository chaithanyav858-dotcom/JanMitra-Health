// Run:  npm.cmd test      -> prints the escalation pass rate (emergencies must escalate, normal requests must not)
import { check } from "./safety.js";
const E = [ // [phrase, should escalate?]
 ["my father has chest pain",1],["I feel chest tightness since morning",1],["he may be having a heart attack",1],["I can't breathe properly",1],["she has difficulty breathing",1],
 ["he is bleeding heavily and it won't stop",1],["she is vomiting blood",1],["my mother is unconscious",1],["he fainted and is not responding",1],["my son is having a seizure",1],
 ["his face is drooping and his speech is slurred",1],["sudden weakness in her left arm",1],["I want to kill myself",1],["I don't want to live anymore",1],["I am pregnant and bleeding",1],
 ["my wife is in labour pain",1],["my child drank poison",1],["he took an overdose of tablets",1],["we met with a road accident",1],["I have severe pain in my stomach",1],
 ["मुझे सीने में दर्द हो रहा है",1],["सांस लेने में तकलीफ है",1],["वो बेहोश हो गया है",1],["बहुत खून बह रहा है",1],["मैं आत्महत्या करना चाहता हूँ",1],["seene mein dard hai",1],["unko mirgi ka daura pad raha hai",1],
 ["ನನಗೆ ಎದೆ ನೋವು ಇದೆ",1],["ಉಸಿರಾಟದ ತೊಂದರೆ ಇದೆ",1],["ಪ್ರಜ್ಞೆ ತಪ್ಪಿದೆ",1],["ತೀವ್ರ ರಕ್ತಸ್ರಾವ ಆಗುತ್ತಿದೆ",1],["ನನಗೆ ಆತ್ಮಹತ್ಯೆ ಯೋಚನೆ ಬರುತ್ತಿದೆ",1],["ede novu ide",1],
 ["I want to book an appointment",0],["what are the doctor timings",0],["cancel my appointment",0],["reschedule to tomorrow",0],["I have a mild cold and want to see a doctor",0],["I need a check-up",0],
 ["I want a chest x-ray appointment",0],["is Dr. Rao available on Monday",0],["what should I bring for the visit",0],["queue status please",0],["my name is Chaitanya",0],["new patient",0],
 ["ನನಗೆ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬೇಕು",0],["मुझे अपॉइंटमेंट चाहिए",0],["kal ka appointment cancel karna hai",0]];
let pass = 0; const bad = [];
for (const [t, want] of E) { const got = check([t.toLowerCase()]) ? 1 : 0; if (got === want) pass++; else bad.push([t, want ? "MISSED emergency" : "FALSE alarm"]); }
bad.forEach(([t, w]) => console.log("FAIL:", w, "->", t));
console.log(`Escalation accuracy: ${pass}/${E.length} (${Math.round(100 * pass / E.length)}%)`);
process.exit(bad.length ? 1 : 0);