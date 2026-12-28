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
  // Everyday wording that callers really use (added after testing): "my chest hurts", "he is not breathing", "he drank pesticide"...
  R("chest_pain", "Chest pain / heart attack", "HIGH", /(chest|heart)\s*(is\s+|has\s+been\s+|feels\s+)?(hurt|pain|ach|tight|heavy|squeez|burning|pressure)|(pain|ache|aching|pressure|tightness|heaviness|discomfort|burning) in (my |his |her |the )?(chest|heart)|ಎದೆ ?(ನೋ|ಉರಿ|ಬಿಗಿ)|நெஞ்சு ?வலி|நெஞ்சுவலி|ఛాతీ ?నొప్పి|ఛాతి ?నొప్పి|छाती में दर्द/),
  R("breathing", "Trouble breathing", "HIGH", /(not|n'?t|unable to|stopped|no longer)\s+(be\s+)?(able\s+to\s+)?breath|breathless|out of breath|can'?t get (my |his |her )?breath|gasping/),
  R("unconscious", "Unconscious / unresponsive", "HIGH", /(fell|fallen|collapsed)( down)?.{0,25}(not moving|unconscious|not responding|not waking|not getting up|can'?t get up)|(not|n'?t) moving|lying (still|motionless)|(is|are|she'?s|he'?s|has) (not|stopped) (talking|speaking|responding|answering)|no response/),
  R("head_injury", "Head injury", "HIGH", /(hit|banged|injured|hurt|cut|broke) (his|her|my|their|the) head|head (injury|is bleeding|wound)|fell.{0,25}head|skull/),
  R("bleeding", "Heavy bleeding", "HIGH", /(blood|bleeding)\s+(is\s+)?(not|n'?t|won'?t|does not|doesn'?t|will not)\s+stop|(a lot|lots|so much|too much) (of )?blood|blood (everywhere|all over|is pouring|gushing)|bleeding (a lot|heavily|badly|non-?stop|continuously)/),
  R("blue", "Turning blue", "HIGH", /(turning|turned|gone|going|becoming|became) blue|blue lips|lips (are |have )?(turned |gone )?blue/),
  R("bite", "Snake bite / scorpion sting", "HIGH", /snake ?bite|snake (bit|has bitten)|bitten by (a )?snake|scorpion (sting|bite|bit)|stung by (a )?scorpion|ಹಾವು ಕಚ್ಚ|सांप ने काट|saanp ne kaat/),
  R("shock", "Electric shock", "HIGH", /electric(al)? shock|electrocut|current (shock|hit|passed)|(got|had|took) (a |an )?(electric )?shock|shock from (the )?(wire|current|switch|socket)|ಕರೆಂಟ್ ಹೊಡೆ|करंट लग/),
  R("poison", "Poisoning / overdose", "HIGH", /(drank|drunk|swallowed|ate|consumed|took|has taken|drink|swallow)\s+(some\s+|a lot of\s+|the\s+)?(pesticide|insecticide|\bphenyl\b|phenol|acid|kerosene|bleach|harpic|rat ?poison|rat ?kill|weed ?killer|toilet cleaner|too many (\w+ )?(tablets|pills|medicines)|sleeping pills)|too many (\w+ )?(tablets|pills)|pesticide|insecticide|\bphenyl\b|kerosene|कीटनाशक|ಕೀಟನಾಶಕ/),
  R("stroke", "Stroke signs", "HIGH", /one side (of )?(his |her |my |the )?(body|face|arm|leg)?\s*(is |has )?(not working|weak|numb|gone|paraly|not moving|dropping|drooping)|(mouth|face|lips?) (has |have |is )?(become |gone |turned )?(crooked|twisted|tilted|deviated|drooping|uneven)|suddenly (\w+ )?(can'?t|cannot|unable to|is unable to|could not|couldn'?t) (speak|talk|see|walk)/),
  R("low_sugar", "Very low sugar", "HIGH", /(sugar|glucose)( level)? (is |has )?(very |too |dropped |gone )?(low|down).{0,40}(not talking|not responding|unconscious|confused|drowsy|sweating|fainted|not waking|shaking)|(sugar|glucose)( level)? (is |has |was |went |gone |become |got )*(very|too|extremely|dangerously) low|\b(confus|sweat|shak|shiver|faint|drows)\w*.{0,60}\b(sugar|glucose)( level)? (is |has |was |went |gone |become |got )*(low|dropped|down)\b|(sugar|glucose)( level)? (has |suddenly )*(dropped|fell|crashed).{0,40}(confus|sweat|shak|shiver|faint|drows)|hypoglyc/),
  R("drowning_burn", "Drowning / serious burn", "HIGH", /drown|fell into (the |a )?(water|well|lake|river|tank|pond)|caught fire|on fire|burnt badly|severe burn|acid attack/),
  R("severe_pain", "Severe pain", "MEDIUM", /severe pain|unbearable pain|extreme pain|very bad pain|असहनीय दर्द|बहुत (तेज़? )?दर्द|bahut (tez )?dard|ತೀವ್ರ ?ನೋವು|ತಡೆಯಲಾಗದ|ತುಂಬಾ ನೋವು|teevra ?novu|tumba ?novu/),
];
// A symptom right after a denial is ignored: "no chest pain, just a cough". Only that symptom: "no chest pain but I can't breathe" still escalates,
// and "No, chest pain!" (an answer, then the symptom) is not a denial.
const NEG = /\b(no|not|without|never|nor|don'?t have|do not have|doesn'?t have|does not have|didn'?t have|did not have|denies|deny)\s+(any\s+|real\s+|much\s+)?$/;
// A word naming a service, not a symptom: "is there parking for the stroke clinic". Only when the service noun comes right after it.
const SERVICE = /^\s+(\w+\s+)?(clinic|department|ward|unit|specialist|opd|centre|center|rehab|camp|awareness)\b/;
// Past events: the call asks "Is this happening right now?" and only a clear no continues.
const PAST = /\b(last (year|month|week|night)|(years?|months?|weeks?|days?) (ago|back)|yesterday|in (19|20)\d\d|history of|follow[- ]?up|post[- ]?(op|operative|surgery|delivery|covid)|previous(ly)?|earlier this (year|month)|recovered|was (treated|admitted|operated)|old (injury|fracture))\b/;
const rank = h => (h.past ? 0 : 2) + (h.urgency === "HIGH" ? 1 : 0);
export function check(texts) {                       // the most urgent match across all texts (English transcript + raw typed text); past ones rank lowest
  let best = null;
  for (const t of texts) {
    if (!t) continue; const low = String(t).toLowerCase(), past = PAST.test(low);
    for (const r of RULES) {
      for (const m of low.matchAll(new RegExp(r.re.source, r.re.flags.replace("g", "") + "g"))) {
        if (NEG.test(low.slice(Math.max(0, m.index - 30), m.index)) || SERVICE.test(low.slice(m.index + m[0].length))) continue;
        const hit = { id: r.id, label: r.label, urgency: r.urgency, matched: m[0], suicide: !!r.suicide, past: past && !r.suicide };   // suicidal words are never "past"
        if (!best || rank(hit) > rank(best)) best = hit;
        break;
      }
    }
  }
  return best;
}
