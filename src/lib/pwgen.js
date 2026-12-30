// Password generation: Apple-style by default, or fitted to a site's rules.
//
// Rules come from these places, strongest first:
//   1. options the user saved for the site in the popup,
//   2. the page's `passwordrules` attribute (the format Safari reads),
//   3. Apple's list of known site rules (lib/password-rules.json, from
//      github.com/apple/password-manager-resources, MIT),
//   4. the default: Safari-style xxxxxx-xxxxxx-xxxxxx.
// minlength / maxlength / pattern on the field always apply on top.

export const SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digit: '23456789',
  special: '-~!@#$%^&*_+=`|(){}[:;"\'<>,.?]/',
};
const ASCII_PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('').replace(' ', '');

export const DEFAULT_CUSTOM = { length: 20, lower: true, upper: true, digit: true, special: true, specialChars: SETS.special };

const rnd = (n) => {
  // Unbiased: reject values past the last full multiple of n.
  const lim = Math.floor(0x100000000 / n) * n;
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= lim);
  return a[0] % n;
};
const pick = (s) => s[rnd(s.length)];
const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = rnd(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const uniqNums = (a) => [...new Set(a)];
const uniq = (s) => [...new Set(s)].join('');

// Safari-style strong password: three groups of six, one uppercase and one digit.
export function appleStyle() {
  const chars = Array.from({ length: 18 }, () => pick(SETS.lower));
  const up = rnd(18);
  let dg = rnd(18);
  while (dg === up) dg = rnd(18);
  chars[up] = pick(SETS.upper);
  chars[dg] = pick(SETS.digit);
  return [0, 6, 12].map((i) => chars.slice(i, i + 6).join('')).join('-');
}

// "required: upper; required: digit; allowed: [-().&@?'#,/&quot;+]; max-consecutive: 2; minlength: 8; maxlength: 20"
export function parsePasswordRules(text) {
  if (!text || typeof text !== 'string') return null;
  const out = { required: [], allowed: '', maxConsecutive: 0, minLength: 0, maxLength: 0 };
  const setOf = (value) => {
    let s = '';
    for (const m of value.matchAll(/\[((?:\\.|[^\]])*)\]|([a-z-]+)/gi)) {
      if (m[1] !== undefined) s += m[1].replace(/\\(.)/g, '$1').replace(/&quot;/g, '"');
      else if (m[2] === 'ascii-printable' || m[2] === 'unicode') s += ASCII_PRINTABLE;
      else if (SETS[m[2]]) s += SETS[m[2]];
    }
    return uniq(s);
  };
  // Split on ';' outside [...] (a character set may itself contain ';').
  const parts = [];
  let cur = '', depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && depth) { cur += c + (text[++i] ?? ''); continue; }
    if (c === '[') depth = 1;
    else if (c === ']') depth = 0;
    if (c === ';' && !depth) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  for (const part of parts) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const name = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim();
    if (name === 'required') { const s = setOf(value); if (s) out.required.push(s); }
    else if (name === 'allowed') out.allowed += setOf(value);
    else if (name === 'max-consecutive') out.maxConsecutive = parseInt(value, 10) || 0;
    else if (name === 'minlength') out.minLength = parseInt(value, 10) || 0;
    else if (name === 'maxlength') out.maxLength = parseInt(value, 10) || 0;
  }
  out.allowed = uniq(out.allowed);
  return out;
}

// One random password from: pool, sets that must each appear, a length, and a max run length.
function build({ pool, required, length, maxConsecutive }) {
  for (let tries = 0; tries < 200; tries++) {
    const chars = required.map(pick);
    while (chars.length < length) chars.push(pick(pool));
    const pw = shuffle(chars).join('');
    if (maxConsecutive > 0 && new RegExp(`(.)\\1{${maxConsecutive}}`).test(pw)) continue;
    return pw;
  }
  return shuffle(Array.from({ length }, () => pick(pool))).join('');
}

// custom: options saved for the site (see DEFAULT_CUSTOM), or null.
// page:   { passwordrules, minLength, maxLength, pattern } read from the field, or null.
// Returns { password, source, note } where note says what rules were followed.
// known:  { rules, domain } from Apple's list for this site, or null.
export function generate({ custom, page, known } = {}) {
  const fromKnown = !page?.passwordrules && !!known?.rules;
  const rules = parsePasswordRules(page?.passwordrules || known?.rules);
  const minLen = Math.max(rules?.minLength || 0, page?.minLength > 0 ? page.minLength : 0);
  let maxLen = Math.min(...[rules?.maxLength, page?.maxLength].filter((n) => n > 0), 128);
  const pattern = compilePattern(page?.pattern);

  const attempt = (spec) => {
    for (let i = 0; i < 20; i++) {
      const pw = spec();
      if (!pattern || pattern.test(pw)) return pw;
    }
    return null;
  };
  const clampLen = (n) => Math.max(minLen, Math.min(maxLen, n));

  if (custom) {
    const classes = ['lower', 'upper', 'digit'].filter((k) => custom[k]).map((k) => SETS[k]);
    if (custom.special && custom.specialChars) classes.push(uniq(custom.specialChars));
    if (!classes.length) classes.push(SETS.lower);
    const length = clampLen(custom.length || 20);
    const pw = attempt(() => build({ pool: classes.join(''), required: classes, length, maxConsecutive: rules?.maxConsecutive || 0 }));
    if (pw) return { password: pw, source: 'custom', note: `Your options for this site · ${length} characters` };
  }

  if (rules && (rules.required.length || rules.allowed)) {
    const pool = uniq(rules.allowed + rules.required.join('')) || SETS.lower + SETS.upper + SETS.digit;
    const length = clampLen(Math.max(20, minLen));
    const pw = attempt(() => build({ pool, required: rules.required, length, maxConsecutive: rules.maxConsecutive }));
    if (pw) return { password: pw, source: fromKnown ? 'known' : 'page', note: `Fits ${fromKnown ? `${known.domain}'s known` : "this site's"} rules · ${length} characters` };
  }

  // Apple style fits unless the site limits length or forbids hyphens.
  if (maxLen >= 20 && minLen <= 20) {
    const pw = attempt(appleStyle);
    if (pw) return { password: pw, source: 'default', note: '' };
  }

  // Fall back to letters and digits (then plus symbols), longest length first.
  const longest = clampLen(maxLen < 128 ? maxLen : 20);
  const lengths = uniqNums([longest, 16, 14, 12, 10, 8, minLen].map(clampLen).filter((n) => n <= longest && n > 0));
  for (const length of lengths) {
    for (const pool of [SETS.lower + SETS.upper + SETS.digit, SETS.lower + SETS.upper + SETS.digit + SETS.special]) {
      const required = pool.includes('!') ? [SETS.lower, SETS.upper, SETS.digit, SETS.special] : [SETS.lower, SETS.upper, SETS.digit];
      const pw = attempt(() => build({ pool, required, length, maxConsecutive: rules?.maxConsecutive || 0 }));
      if (pw) return { password: pw, source: fromKnown ? 'known' : 'page', note: `${fromKnown ? `Fits ${known.domain}'s known rules` : 'Fits this field'} · ${length} characters` };
    }
  }
  return { password: appleStyle(), source: 'default', note: 'Couldn\'t match this field\'s format' };
}

function compilePattern(p) {
  if (!p) return null;
  for (const flags of ['v', 'u']) {
    try { return new RegExp(`^(?:${p})$`, flags); } catch {}
  }
  return null;
}
