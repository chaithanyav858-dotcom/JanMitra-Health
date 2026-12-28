// Guard for machine translation: a wrong appointment time is worse than a sentence in English.
// Every clock time in the English sentence must still be in the translation, and no new half-hour may appear.
const digits = t => String(t).replace(/[\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F]/g, c => c.charCodeAt(0) & 15 ? String((c.charCodeAt(0) - 6) & 15) : "0");   // Indian digits -> 0-9
const TIME = /\b(\d{1,2})(?::(\d{2}))?(?=\s*(?:AM|PM)\b|\s+to\s+\d{1,2}(?::\d{2})?\s*(?:AM|PM)\b)/g;
export function timesKept(en, out) {
  const want = [...String(en).matchAll(TIME)].map(m => [+m[1], m[2] || "00"]); if (!want.length) return true;
  const got = [...digits(out).matchAll(/(\d{1,2})(?:[:.](\d{2}))?(?!\d)/g)].map(m => [+m[1], m[2] || "00"]), same = (a, b) => a[1] === b[1] && (a[0] === b[0] || a[0] + 12 === b[0]);
  const count = (list, x) => list.filter(y => same(x, y)).length;
  return want.every(x => count(got, x) >= want.filter(y => y[0] === x[0] && y[1] === x[1]).length) && got.every(y => y[1] === "00" || want.some(x => same(x, y)));
}
export const longTimes = en => String(en).replace(TIME, (m, h, mm) => `${h}:${mm || "00"}`);   // "9 to 9:30 AM" -> "9:00 to 9:30 AM": a second wording to try
