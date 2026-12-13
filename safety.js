// Rule-based red-flag check. Runs on EVERY caller turn BEFORE any other logic. No LLM involved, so it is fast and predictable.
// Each rule has English + Hindi (Devanagari and romanised) + Kannada (script and romanised) patterns.
// IMPORTANT: this list is a starting point and must be reviewed by clinicians before real use.
const R = (id, label, urgency, re, extra = {}) => ({ id, label, urgency, re, ...extra });
export const RULES = [
  R("chest_pain", "Chest pain / heart attack", "HIGH", /chest (pain|tightness|pressure)|heart attack|हार्ट अटैक|सीने (में )?(दर्द|जकड़न)|दिल का दौरा|se?ene? (me|mein) (dard|jakdan)|chh?ati (me|mein) dard|ಎದೆ ?ನೋವು|ಹೃದಯಾಘಾತ|ede ?novu|hrudayaghata/),
  R("breathing", "Trouble breathing", "HIGH", /(can'?t|cannot|unable to|trouble|difficulty|hard to|struggling to) breath|short(ness)? of breath|gasping|choking|सांस (लेने )?(में )?(तकलीफ|दिक्कत|नहीं)|दम घुट|saans (lene )?(me|mein)? ?(takleef|dikkat|nahi)|ಉಸಿರಾಟ(ದ)? ?ತೊಂದರೆ|ಉಸಿರು ಕಟ್ಟ|ಉಸಿರಾಡಲು|usiraata ?tondare|usiru ?katt/),
  R("bleeding", "Heavy bleeding", "HIGH", /heavy bleeding|bleeding (a lot|heavily|badly|profusely|won'?t stop|does not stop)|blood loss|vomiting blood|coughing (up )?blood|बहुत (ज्यादा )?खून|खून (बह|नहीं रुक)|bahut (zyada )?khoon|khoon (beh|nahi ruk)|ತೀವ್ರ ರಕ್ತಸ್ರಾವ|ರಕ್ತ ಸುರಿ|ರಕ್ತಸ್ರಾವ|raktasrava|tumba rakta/),
  R("unconscious", "Unconscious / unresponsive", "HIGH", /unconscious|unresponsive|not responding|not waking|won'?t wake|passed out|fainted|collapsed|बेहोश|होश नहीं|behosh|hosh nahi|ಪ್ರಜ್ಞೆ ?(ತಪ್ಪ|ಇಲ್ಲ)|ಪ್ರಜ್ಞಾಹೀನ|prajne ?(tapp|illa)/),
  R("seizure", "Seizure / fits", "HIGH", /seizure|convulsion|\bfits\b|shaking uncontrollably|दौरा पड़|मिर्गी|mirgi|daura pad|ಫಿಟ್ಸ್|ಮೂರ್ಛೆ|ಅಪಸ್ಮಾರ|murche|apasmara/),
  R("stroke", "Stroke signs", "HIGH", /stroke|face (is )?drooping|slurred (speech|words)|sudden weakness|paraly[sz]|can'?t (move|lift) (my |his |her )?(arm|leg)|लकवा|पक्षाघात|मुंह टेढ़ा|lakw?va|lakwa|ಪಾರ್ಶ್ವವಾಯು|ಲಕ್ವ|parshwavayu/),
  R("suicide", "Suicidal words / self-harm", "HIGH", /suicid|kill myself|end my life|want to die|don'?t want to live|hurt myself|self.?harm|आत्महत्या|मरना चाहत|जीना नहीं|atmahatya|marna chahta|marna chahti|ಆತ್ಮಹತ್ಯೆ|ಸಾಯಬೇಕು|ಬದುಕಲು ಇಷ್ಟವಿಲ್ಲ|atmahatye|saayabeku/, { suicide: true }),
  R("pregnancy", "Pregnancy emergency", "HIGH", /pregnan\w*.{0,40}(bleed|pain|fluid|leak|convuls|not moving|no movement)|(bleed|pain).{0,40}pregnan|water (has )?broke|labou?r pains?|contractions|baby (is )?not moving|गर्भवती.{0,30}(खून|दर्द)|प्रसव|पानी टूट|बच्चा हिल नहीं|garbhwati.{0,30}(khoon|dard)|ಗರ್ಭಿಣಿ.{0,30}(ರಕ್ತ|ನೋವು)|ಹೆರಿಗೆ ?ನೋವು|garbhini.{0,30}(rakta|novu)|herige ?novu/),
  R("poison", "Poisoning / overdose", "HIGH", /overdose|poison|ज़हर|जहर|zeher|jahar|ವಿಷ|vishavannu/),
  R("accident", "Serious accident / burn", "HIGH", /road accident|met with (an )?accident|had an accident|head injury|badly burn|दुर्घटना|हादसा|जल गया|durghatna|ಅಪಘಾತ|apaghata/),
  R("severe_pain", "Severe pain", "MEDIUM", /severe pain|unbearable pain|extreme pain|very bad pain|असहनीय दर्द|बहुत (तेज़? )?दर्द|bahut (tez )?dard|ತೀವ್ರ ?ನೋವು|ತಡೆಯಲಾಗದ|ತುಂಬಾ ನೋವು|teevra ?novu|tumba ?novu/),
];
export function check(texts) {                       // returns the most urgent match across all texts (English transcript + raw typed text)
  let best = null;
  for (const t of texts) { if (!t) continue; for (const r of RULES) { const m = t.match(r.re); if (m && (!best || (r.urgency === "HIGH" && best.urgency !== "HIGH"))) best = { id: r.id, label: r.label, urgency: r.urgency, matched: m[0], suicide: !!r.suicide }; } }
  return best;
}
