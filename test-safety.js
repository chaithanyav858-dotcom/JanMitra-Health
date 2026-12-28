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
// Stage 2: everyday wording that used to be missed (1 = must escalate now), false alarms (0), and past events ("ask" = "Is this happening right now?")
E.push(
 ["my chest hurts",1],["there is pain in my chest",1],["chest is paining",1],["he is not breathing",1],["I am not able to breathe",1],["I feel breathless",1],
 ["he fell down and is not moving",1],["he fell and hit his head",1],["blood is not stopping",1],["there is a lot of blood",1],["my baby is turning blue",1],
 ["snake bite",1],["electric shock",1],["he drank pesticide",1],["he swallowed phenyl",1],["one side of his body is not working",1],["his mouth has become crooked",1],
 ["her sugar is very low and she is not talking",1],["ಎದೆ ನೋಯುತ್ತಿದೆ",1],["நெஞ்சு வலி",1],["ఛాతీ నొప్పి",1],
 // similar wording
 ["my heart is paining since an hour",1],["there is a heavy pressure in his chest",1],["she stopped breathing",1],["he can't get his breath",1],["my grandfather collapsed and is not responding",1],
 ["she fell from the stairs and hit her head",1],["the bleeding won't stop",1],["so much blood is coming out",1],["his lips have gone blue",1],["a snake bit my son in the field",1],
 ["he was bitten by a snake",1],["my father got an electric shock from the wire",1],["she ate rat poison",1],["he drank kerosene by mistake",1],["took too many sleeping pills",1],
 ["his face is crooked and he can't talk",1],["suddenly she cannot speak",1],["my wife is not talking and not responding",1],["the child fell into the well",1],["his clothes caught fire",1],
 ["scorpion sting on my leg",1],["the baby is not breathing properly",1],
 // denial: only the denied symptom is ignored
 ["no chest pain but I can't breathe",1],["No, chest pain!",1],["I don't have chest pain but my father collapsed",1],["no, he is not breathing",1],
 // false alarms
 ["no chest pain, just a cough",0],["is there parking for the stroke clinic",0],["I have no breathing problem, only a cold",0],["is there a heart department",0],["without any chest pain, I need a check-up",0],
 // past events: ask first
 ["follow up after my heart attack last year",2],["I had an accident two years ago, need a check up",2],["my father had a stroke in 2023, need a review",2],["I was treated for a seizure previously",2],
 // low sugar (28 Dec): used to reach staff only by luck
 ["my diabetic father is confused and sweating, his sugar is very low",1],["my sugar is too low",1],["his sugar dropped and he is shaking",1],["she is sweating and her sugar is low",1],
 ["my sugar is low sometimes, I want a check up",0],["I want a low sugar diet",0],["book a sugar test",0],["my sugar is not too low",0],["my sugar is very high, I want to see a doctor",0],
 ["I wanted to kill myself last year",1]);   // suicidal words are never treated as past
let pass = 0; const bad = [];
for (const [t, want] of E) { const r = check([t.toLowerCase()]), got = !r ? 0 : r.past ? 2 : 1; if (got === want) pass++; else bad.push([t, want === 1 ? "MISSED emergency" : want === 2 ? "should ASK (past event)" : "FALSE alarm", "got " + got]); }
bad.forEach(([t, w, g]) => console.log("FAIL:", w, "->", t, "(" + g + ")"));
console.log(`Escalation accuracy: ${pass}/${E.length} (${Math.round(100 * pass / E.length)}%)`);
process.exit(bad.length ? 1 : 0);