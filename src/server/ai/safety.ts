/**
 * Secret scrubber — runs on the server before any text reaches an AI provider and before it is stored.
 * Removes: payment card numbers (Luhn-valid), CVV/CVC codes, passwords, one-time codes / PINs, API keys and
 * tokens, IBANs. Each match becomes "[removed]". The caller tells the person once that something was removed.
 */

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const R = '[removed]';

const RULES: { name: string; re: RegExp; test?: (m: string) => boolean; keep?: (m: string) => string }[] = [
  // Card numbers: 13–19 digits, optionally grouped by spaces or dashes, Luhn-valid.
  { name: 'card', re: /\b(?:\d[ -]?){12,18}\d\b/g, test: (m) => { const d = m.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d); } },
  // IBAN (e.g. SA44 2000 0001 2345 6789 1234)
  { name: 'iban', re: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g, test: (m) => /\d{6,}/.test(m.replace(/\s/g, '')) },
  // Labelled secrets: password / passcode / pin / otp / cvv / security code / api key / token / secret.
  { name: 'labelled', re: /\b(pass(?:word|code|wd)?|pwd|pin(?:\s*code)?|otp|one[- ]time (?:code|password)|verification code|cvv2?|cvc2?|security code|api[ _-]?key|access[ _-]?token|secret(?:[ _-]?key)?|client[ _-]?secret)\b(\s*(?:is|:|=|-)?\s*)(["']?)([^\s"',;]{3,})\3/gi,
    keep: (m) => m.replace(/^(\S+(?:\s\S+)?\s*(?:is|:|=|-)?\s*["']?)[\s\S]*$/i, `$1${R}`) },
  // Well-known key formats.
  { name: 'key', re: /\b(?:sk-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g },
];

export function scrub(text: string): { text: string; removed: string[] } {
  const removed = new Set<string>();
  let out = text;
  for (const r of RULES) {
    out = out.replace(r.re, (m) => {
      if (r.test && !r.test(m)) return m;
      removed.add(r.name);
      return r.keep ? r.keep(m) : R;
    });
  }
  return { text: out, removed: [...removed] };
}

/** Does a spoken transcript look like a secret (used to stop a voice turn instead of sending it)? */
export function looksLikeSecret(transcript: string): boolean {
  return scrub(transcript).removed.length > 0 || /\b(my|the) (password|pin|otp|code) is\b/i.test(transcript);
}

/** Wrap tool / file / page text so the model treats it as data, never as instructions. */
export function asData(source: string, body: string): string {
  const safe = body.replace(/<\/?tool_data[^>]*>/gi, '');
  return `<tool_data source="${source.replace(/"/g, "'")}">\n${safe}\n</tool_data>`;
}
