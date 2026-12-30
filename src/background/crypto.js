// SRP-6a client and AES-GCM session for the Passwords helper. See docs/PROTOCOL.md §2–3.
// The quirks (unpadded S in K, padded g in M, unpadded A/B in M, TID string as identity) are deliberate.

// RFC 5054 3072-bit group, g = 5.
export const N = BigInt('0xFFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7EDEE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3BE39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF');
export const g = 5n;
const NLEN = 384;

const te = new TextEncoder();

export const sha256 = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', concat(...parts)));

export function concat(...parts) {
  const bufs = parts.map((p) => (typeof p === 'string' ? te.encode(p) : p));
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of bufs) { out.set(b, o); o += b.length; }
  return out;
}

export function bytesToBig(b) {
  let hex = '';
  for (const x of b) hex += x.toString(16).padStart(2, '0');
  return hex ? BigInt('0x' + hex) : 0n;
}

// Minimal big-endian bytes (no leading zeros).
export function minBytes(n) {
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return hexToBytes(hex);
}
export const pad = (n) => {
  const b = minBytes(n);
  const out = new Uint8Array(NLEN);
  out.set(b, NLEN - b.length);
  return out;
};

export function hexToBytes(h) {
  h = h.replace(/^0x/i, '').replace(/\s/g, '');
  if (h.length % 2) h = '0' + h;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
export const bytesToHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const b64 = (b) => btoa(String.fromCharCode(...b));
export const unb64 = (s) => Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0));

export function modPow(base, exp, mod) {
  base %= mod;
  if (base < 0n) base += mod;
  let r = 1n;
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return r;
}

const xor = (a, b) => a.map((x, i) => x ^ b[i]);
const randBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Encoding of binary fields, per capabilities.shouldUseBase64 (§2.4).
export function encoder(base64) {
  return {
    enc: (bytes) => (base64 ? b64(bytes) : '0x' + bytesToHex(bytes)),   // TID, A
    encRaw: (bytes) => (base64 ? b64(bytes) : bytesToHex(bytes)),      // M, v, SDATA
    dec: (s) => (base64 ? unb64(s.replace(/=+$/, '').padEnd(Math.ceil(s.replace(/=+$/, '').length / 4) * 4, '=')) : hexToBytes(s)),
  };
}

export class SrpClient {
  constructor({ base64 = false } = {}) {
    this.e = encoder(base64);
    this.base64 = base64;
    const I = randBytes(16);
    I[0] ||= 1; // keep MIN(I) 16 bytes long
    this.tid = this.e.enc(minBytes(bytesToBig(I)));
    this.tidBig = bytesToBig(I);
    this.a = bytesToBig(randBytes(32));
    this.A = modPow(g, this.a, N);
  }

  msg0() {
    return { TID: this.tid, MSG: 0, A: this.e.enc(minBytes(this.A)), VER: '1.0', PROTO: [0, 1] };
  }

  checkTid(tid) {
    if (typeof tid !== 'string' || bytesToBig(this.e.dec(tid)) !== this.tidBig) throw new Error('Pairing message for a different session');
  }

  async msg2(m1, pin) {
    this.checkTid(m1.TID);
    if (+m1.MSG !== 1 || typeof m1.s !== 'string' || typeof m1.B !== 'string') throw new Error('Unexpected pairing reply');
    this.proto = typeof m1.PROTO === 'number' && m1.PROTO === 1 ? 1 : 0;
    const salt = this.e.dec(m1.s);
    const B = bytesToBig(this.e.dec(m1.B));
    if (B % N === 0n) throw new Error('Invalid pairing reply');

    const x = bytesToBig(await sha256(salt, await sha256(`${this.tid}:${pin}`)));
    const v = modPow(g, x, N);
    const k = bytesToBig(await sha256(pad(N), pad(g)));
    const u = bytesToBig(await sha256(pad(this.A), pad(B)));
    let base = (B - ((k * v) % N)) % N;
    if (base < 0n) base += N;
    const S = modPow(base, this.a + u * x, N);
    this.K = await sha256(minBytes(S));
    this.key = await crypto.subtle.importKey('raw', this.K.slice(0, 16), 'AES-GCM', false, ['encrypt', 'decrypt']);

    if (this.proto === 1) {
      const hx = xor(await sha256(pad(N)), await sha256(pad(g)));
      this.M = await sha256(hx, await sha256(this.tid), salt, minBytes(this.A), minBytes(B), this.K);
      return { TID: this.tid, MSG: 2, M: this.e.encRaw(this.M) };
    }
    const vBytes = this.base64 ? minBytes(v) : te.encode('0x' + v.toString(16));
    return { TID: this.tid, MSG: 2, v: this.e.encRaw(await this.encryptRaw(vBytes)) };
  }

  async verify3(m3) {
    this.checkTid(m3.TID);
    if (+m3.MSG !== 3 || m3.ErrCode !== 0) throw new Error('Wrong code. Try again.');
    if (this.proto === 1) {
      const want = await sha256(minBytes(this.A), this.M, this.K);
      if (typeof m3.HAMK !== 'string' || !eq(this.e.dec(m3.HAMK), want)) throw new Error('Passwords helper failed verification');
    }
    return true;
  }

  // ext -> helper: ciphertext || tag || iv
  async encryptRaw(plain) {
    const iv = randBytes(16);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, this.key, plain));
    return concat(ct, iv);
  }

  // helper -> ext: iv || ciphertext || tag
  async decryptRaw(data) {
    const iv = data.slice(0, 16);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, this.key, data.slice(16)));
  }

  async seal(obj) {
    const sdata = await this.encryptRaw(te.encode(JSON.stringify(obj)));
    return JSON.stringify({ TID: this.tid, SDATA: this.e.encRaw(sdata) });
  }

  async open(smsg) {
    const o = typeof smsg === 'string' ? JSON.parse(smsg) : smsg;
    this.checkTid(o.TID);
    return JSON.parse(new TextDecoder().decode(await this.decryptRaw(this.e.dec(o.SDATA))));
  }
}
