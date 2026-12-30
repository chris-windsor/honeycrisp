// otpauth:// parsing, base32 and TOTP, used to preview a code before saving it.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(s) {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error('Setup key must be base32 (letters A–Z and digits 2–7).');
  let bits = 0, val = 0;
  const out = [];
  for (const ch of clean) {
    val = (val << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

// Accepts an otpauth:// URI, an otpauth-migration:// URI (rejected with a clear message), or a bare base32 key.
export function parseOtp(input, defaults = {}) {
  const text = String(input || '').trim();
  if (/^otpauth-migration:/i.test(text)) {
    throw new Error('That is a Google Authenticator export QR. Export accounts one at a time, or use each site\'s own QR.');
  }
  if (/^otpauth:/i.test(text)) {
    const u = new URL(text);
    const type = u.hostname.toLowerCase();
    if (type !== 'totp' && type !== 'hotp') throw new Error(`Unsupported OTP type "${type}".`);
    let label = decodeURIComponent(u.pathname.replace(/^\//, ''));
    let issuer = u.searchParams.get('issuer') || '';
    let account = label;
    const i = label.indexOf(':');
    if (i >= 0) { issuer ||= label.slice(0, i).trim(); account = label.slice(i + 1).trim(); }
    const secret = (u.searchParams.get('secret') || '').replace(/\s/g, '');
    base32Decode(secret); // validate
    return {
      type, secret, account, issuer,
      algorithm: (u.searchParams.get('algorithm') || 'SHA1').toUpperCase(),
      digits: +(u.searchParams.get('digits') || 6),
      period: +(u.searchParams.get('period') || 30),
      counter: +(u.searchParams.get('counter') || 0),
    };
  }
  const secret = text.replace(/[\s-]/g, '').toUpperCase();
  base32Decode(secret);
  return { type: 'totp', secret, account: defaults.account || '', issuer: defaults.issuer || '', algorithm: 'SHA1', digits: 6, period: 30, counter: 0 };
}

export function buildOtpUri(p) {
  const enc = encodeURIComponent;
  const label = p.issuer ? `${enc(p.issuer)}:${enc(p.account || '')}` : enc(p.account || 'Account');
  const q = new URLSearchParams({ secret: p.secret });
  if (p.issuer) q.set('issuer', p.issuer);
  if (p.algorithm && p.algorithm !== 'SHA1') q.set('algorithm', p.algorithm);
  if (p.digits && p.digits !== 6) q.set('digits', String(p.digits));
  if (p.type === 'totp' && p.period && p.period !== 30) q.set('period', String(p.period));
  if (p.type === 'hotp') q.set('counter', String(p.counter || 0));
  return `otpauth://${p.type}/${label}?${q}`;
}

export async function totp(p, now = Date.now()) {
  const key = await crypto.subtle.importKey('raw', base32Decode(p.secret), { name: 'HMAC', hash: { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }[p.algorithm] || 'SHA-1' }, false, ['sign']);
  const step = p.type === 'hotp' ? p.counter : Math.floor(now / 1000 / p.period);
  const msg = new ArrayBuffer(8);
  const dv = new DataView(msg);
  dv.setUint32(0, Math.floor(step / 2 ** 32));
  dv.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  const code = String(bin % 10 ** p.digits).padStart(p.digits, '0');
  const expiresAt = p.type === 'totp' ? (step + 1) * p.period * 1000 : null;
  return { code, expiresAt };
}
