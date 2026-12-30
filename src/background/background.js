// Honey Crisp — background service worker.
// Owns the single native-messaging port to Apple's helper, the SRP session, and the
// small message API used by the content script and popup. Protocol: docs/PROTOCOL.md.
import { SrpClient, b64 } from './crypto.js';
import { generate as generatePw } from '../lib/pwgen.js';
import * as icloud from './icloud.js';

const HOST = 'com.apple.passwordmanager';
const Cmd = {
  EndOp: 0, ChallengePIN: 2, SetIconNTitle: 3, GetLoginNames4URL: 4, GetPassword4LoginName: 5,
  SetPassword4LoginName_URL: 6, NewAccount4URL: 7, TabEvent: 8, PasswordsDisabled: 9, ReloginNeeded: 10,
  LaunchPasswordsApp: 13, Hello: 14, OneTimeCodeAvailable: 15, GetOneTimeCodes: 16, DidFillOneTimeCode: 17,
  DidCancelPINPairing: 19,
};
const Act = { Search: 2, MaybeAdd: 4, GhostSearch: 5 };
const STATUS_OK = 0, STATUS_NO_RESULTS = 3, STATUS_INVALID_SESSION = 9;
const NOT_SAVED_RE = /passwords\s+not\s+saved/i;
// Log: console plus a short ring buffer in storage.local (scripts/debuglog.sh reads it); never secrets.
// log() is for errors and session changes and is always kept. trace() is the detailed protocol log,
// kept only while storage.local.debug is true (set it from the service worker console:
// chrome.storage.local.set({ debug: true })).
const debugLines = [];
let debugFlush = 0;
let debugOn = false;
chrome.storage.local.get('debug').then(({ debug }) => { debugOn = !!debug; });
chrome.storage.onChanged.addListener((c) => { if (c.debug) debugOn = !!c.debug.newValue; });
const trace = (...a) => { if (debugOn) log(...a); };
const log = (...a) => {
  console.log('[pwx]', ...a);
  const line = `${new Date().toISOString().slice(11, 23)} ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
  debugLines.push(line.slice(0, 600));
  if (debugLines.length > 150) debugLines.splice(0, debugLines.length - 150);
  clearTimeout(debugFlush);
  debugFlush = setTimeout(() => chrome.storage.local.set({ debugLog: debugLines.join('\n') }), 200);
};

// ---------- native connection ----------
let port = null;
let capabilities = {};
let helloWaiters = [];
let lastError = '';
let reconnectAt = 0;

let srp = null;          // SrpClient during/after pairing
let paired = false;
let pairing = null;      // { resolveM1, m1 } while waiting for the PIN

let reqSeq = 1000;       // used as the echoed tabId, so replies can be matched to requests
const pending = new Map(); // `${cmd}:${tabId}` -> {resolve, reject, timer}
const pakeWaiters = new Map(); // 'm0' | 'm2' -> resolve

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    lastError = `Can't start the Passwords helper: ${e.message}`;
    port = null;
    return;
  }
  port.onMessage.addListener(onNative);
  port.onDisconnect.addListener(() => {
    lastError = chrome.runtime.lastError?.message || 'Passwords helper exited';
    log('disconnected:', lastError);
    port = null;
    resetSession();
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Passwords helper disconnected')); }
    pending.clear();
    // One quick automatic retry, then wait for the next user action.
    if (Date.now() - reconnectAt > 5000) { reconnectAt = Date.now(); setTimeout(connect, 1000); }
  });
  lastError = '';
  post({ cmd: Cmd.Hello });
}

function post(obj) {
  trace('-> helper', { cmd: obj.cmd, keys: Object.keys(obj) });
  connect();
  if (!port) throw new Error(lastError || 'Passwords helper unavailable');
  port.postMessage(obj);
}

function hello() {
  connect();
  if (Object.keys(capabilities).length) return Promise.resolve(capabilities);
  return new Promise((resolve) => {
    helloWaiters.push(resolve);
    setTimeout(() => resolve(capabilities), 3000);
  });
}

function resetSession() {
  srp = null;
  paired = false;
  pairing = null;
  setIcon();
}

async function onNative(msg) {
  const { cmd } = msg;
  trace('<- helper', { cmd, tabId: msg.tabId, keys: Object.keys(msg), payloadKeys: msg.payload && typeof msg.payload === 'object' ? Object.keys(msg.payload) : typeof msg.payload, STATUS: msg.STATUS });
  if (cmd === Cmd.Hello) {
    capabilities = msg.capabilities || {};
    trace('hello', capabilities);
    resetSession(); // the helper starts a fresh session on every hello
    helloWaiters.splice(0).forEach((r) => r(capabilities));
    return;
  }
  if (cmd === Cmd.ChallengePIN) {
    const payload = typeof msg.payload === 'string' ? JSON.parse(msg.payload) : msg.payload || {};
    const w = pakeWaiters.get(payload.QID);
    pakeWaiters.delete(payload.QID);
    w?.(payload);
    return;
  }
  if (cmd === Cmd.PasswordsDisabled || cmd === Cmd.ReloginNeeded) {
    log('helper asked to re-pair', cmd);
    resetSession();
    return;
  }
  if (cmd === Cmd.OneTimeCodeAvailable) {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'codesAvailable' }).catch(() => {});
    return;
  }
  const key = `${cmd}:${msg.tabId}`;
  const p = pending.get(key);
  if (!p) return logUnsolicited(msg);
  pending.delete(key);
  clearTimeout(p.timer);
  p.resolve(msg);
}

function request(cmd, extra = {}, timeoutMs = 20000) {
  const tabId = extra.tabId ?? ++reqSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(`${cmd}:${tabId}`); reject(new Error('Passwords helper did not answer')); }, timeoutMs);
    pending.set(`${cmd}:${tabId}`, { resolve, reject, timer });
    try { post({ cmd, tabId, frameId: 0, ...extra }); }
    catch (e) { clearTimeout(timer); pending.delete(`${cmd}:${tabId}`); reject(e); }
  });
}

// A message nobody is waiting for (e.g. what the helper sends after its save prompt).
// Log its shape only: keys, STATUS, entry count and the sites, never user names or passwords.
async function logUnsolicited(msg) {
  try {
    const payload = typeof msg.payload === 'string' ? JSON.parse(msg.payload) : msg.payload || {};
    if (!payload.SMSG || !paired) return trace('unsolicited', msg.cmd, { keys: Object.keys(msg), payloadKeys: Object.keys(payload) });
    const data = await srp.open(payload.SMSG);
    const entries = data.Entries || Object.keys(data).filter((k) => k.startsWith('Entry_')).map((k) => data[k]);
    trace('unsolicited', msg.cmd, { QID: payload.QID, STATUS: data.STATUS, keys: Object.keys(data), entries: entries.length,
      sites: entries.map((e) => e?.sites), usrLens: entries.map((e) => String(e?.USR ?? '').length) });
  } catch (e) { log('unsolicited', msg.cmd, 'could not read:', e.message); }
}

// Encrypted request/response.
async function secure(cmd, qid, plain, extra = {}, timeoutMs = 20000) {
  if (!paired) throw Object.assign(new Error('Not connected to Passwords'), { state: 'needsPairing' });
  const SMSG = await srp.seal(plain);
  const reply = await request(cmd, { ...extra, payload: JSON.stringify({ QID: qid, SMSG }) }, timeoutMs);
  const payload = typeof reply.payload === 'string' ? JSON.parse(reply.payload) : reply.payload || {};
  if (!payload.SMSG) return { STATUS: reply.STATUS ?? STATUS_OK, reply };
  let data;
  try { data = await srp.open(payload.SMSG); }
  catch (e) { resetSession(); throw Object.assign(new Error('Session expired, connect again'), { state: 'needsPairing' }); }
  if (data.STATUS === STATUS_INVALID_SESSION) { resetSession(); throw Object.assign(new Error('Session expired, connect again'), { state: 'needsPairing' }); }
  if (data.STATUS !== STATUS_OK && data.STATUS !== STATUS_NO_RESULTS && data.STATUS !== undefined) {
    throw new Error(`Passwords error ${data.STATUS}`);
  }
  trace('decrypted', qid, { STATUS: data.STATUS, keys: Object.keys(data), entries: data.Entries?.length, entryKeys: data.Entries?.[0] && Object.keys(data.Entries[0]),
    // shape only: types/lengths, never the values
    shape: data.Entries?.[0] && Object.fromEntries(Object.entries(data.Entries[0]).map(([k, v]) => [k, k === 'source' ? v : `${typeof v}:${String(v ?? '').length}`])),
    auth: data.RequiresUserAuthenticationToFill });
  data.reply = reply;
  return data;
}

// ---------- pairing ----------
async function pairStart() {
  await hello();
  if (!port) throw new Error(lastError || 'Passwords helper unavailable');
  srp = new SrpClient({ base64: !!capabilities.shouldUseBase64 });
  paired = false;
  const got = new Promise((resolve, reject) => {
    pakeWaiters.set('m0', resolve);
    setTimeout(() => reject(new Error('No reply from Passwords. Is iCloud Keychain turned on?')), 30000);
  });
  post({ cmd: Cmd.ChallengePIN, msg: JSON.stringify({ QID: 'm0', PAKE: b64(new TextEncoder().encode(JSON.stringify(srp.msg0()))), HSTBRSR: 'Chrome' }) });
  const payload = await got;
  pairing = { m1: JSON.parse(atob(payload.PAKE)), at: Date.now() };
  trace('MSG1 fields', Object.keys(pairing.m1), 'PROTO', pairing.m1.PROTO, 'base64', !!capabilities.shouldUseBase64);
  return { ok: true };
}

async function pairPin(pin) {
  if (!pairing || !srp) throw new Error('Start pairing again');
  const m2 = await srp.msg2(pairing.m1, pin);
  const got = new Promise((resolve, reject) => {
    pakeWaiters.set('m2', resolve);
    setTimeout(() => reject(new Error('No reply from Passwords')), 20000);
  });
  post({ cmd: Cmd.ChallengePIN, msg: JSON.stringify({ QID: 'm2', PAKE: b64(new TextEncoder().encode(JSON.stringify(m2))) }) });
  const payload = await got;
  try {
    const m3 = JSON.parse(atob(payload.PAKE));
    trace('MSG3', { keys: Object.keys(m3), ErrCode: m3.ErrCode });
    await srp.verify3(m3);
  } catch (e) {
    log('pairing failed:', e.message);
    // A wrong PIN burns this challenge; start a new one so the next attempt works.
    pairing = null;
    pairStart().catch(() => {});
    throw e;
  }
  pairing = null;
  paired = true;
  setIcon();
  log('paired');
  chrome.storage.local.set({ everPaired: true }); // later reconnects skip the Connect screen
  return { ok: true };
}

function state() {
  if (paired) return 'ready';
  if (!port && lastError) return 'unavailable';
  if (pairing) return 'awaitingPin';
  return 'needsPairing';
}

// ---------- vault operations ----------
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return String(u || ''); } };
const siteCache = new Map(); // host|username -> sites[0], for the follow-up password request

async function lookupLogins(host) {
  const data = await secure(Cmd.GetLoginNames4URL, 'CmdGetLoginNames4URL', { ACT: Act.GhostSearch, URL: host }, { url: host });
  const entries = data.Entries || Object.keys(data).filter((k) => k.includes('Entry_')).sort().map((k) => data[k]);
  return entries.filter((e) => e && !NOT_SAVED_RE.test(e.USR || ''));
}

async function getLogins(url) {
  const host = hostOf(url);
  // Saves go out as host[:port] (like Apple's extension), so on a page with a port look up both forms.
  let port = '';
  try { port = new URL(url).port; } catch {}
  const hosts = port ? [host, `${host}:${port}`] : [host];
  const seen = new Set();
  const entries = (await Promise.all(hosts.map(lookupLogins))).flat().filter((e) => {
    const k = `${e.USR}|${(e.sites || []).join(',')}`;
    return seen.has(k) ? false : seen.add(k);
  });
  trace('logins for', hosts.join(' + '), entries.map((e) => (e.sites || []).join(',')));
  rememberEmails(entries.map((e) => e.USR), 0).catch(() => {});
  return entries.map((e) => {
    const site = e.sites?.[0] || host;
    siteCache.set(`${host}|${e.USR}`, site);
    return { username: e.USR || '', site, title: e.customTitle || '', modified: e.ModDate || e.CDate || '' };
  });
}


// ---------- emails for email fields ----------
// The user's own addresses, kept in storage.local (this browser only): user names that are emails,
// from logins we've looked up, and emails typed into forms. The browser's saved emails can't be read.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
async function rememberEmails(list, weight = 1) {
  const fresh = [...new Set(list.map((e) => String(e || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
  if (!fresh.length) return;
  const hme = new Set(icloud.cachedList()?.hmeEmails?.map((e) => e.hme.toLowerCase()) || []);
  const { emails = {} } = await chrome.storage.local.get('emails');
  for (const e of fresh) {
    if (hme.has(e)) continue; // Hide My Email addresses are listed separately
    emails[e] = { n: (emails[e]?.n || 0) + weight, last: Date.now() };
  }
  const kept = Object.entries(emails).sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last).slice(0, 40);
  await chrome.storage.local.set({ emails: Object.fromEntries(kept) });
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('iCloud is slow to answer')), ms))]);

async function emailSuggestions(url) {
  const host = hostOf(url);
  const { hmeEnabled = true } = await chrome.storage.local.get('hmeEnabled');
  const hmePart = (async () => {
    if (!hmeEnabled) return { state: 'off', existing: [], forwardTo: icloud.cachedList()?.forwardToEmails || [] };
    try {
      const result = await withTimeout(icloud.list(), 4000);
      const existing = icloud.forSite(result, host).map((e) => ({ email: e.hme, label: e.label || e.domain || '' }));
      // One address per site: when the site has one, offer that and not a new one.
      const candidate = existing.length ? '' : await withTimeout(icloud.nextCandidate(), 4000).catch(() => '');
      return { state: 'ready', candidate, existing, forwardTo: result.forwardToEmails || [] };
    } catch (e) {
      return { state: e.state || 'error', error: e.message, existing: [], forwardTo: [] };
    }
  })();
  const [{ emails = {} }, hme] = await Promise.all([chrome.storage.local.get('emails'), hmePart]);
  const own = [...hme.forwardTo, ...Object.entries(emails).sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last).map(([e]) => e)];
  const hmeSet = new Set(hme.existing.map((e) => e.email.toLowerCase()));
  return { hme, emails: [...new Set(own.map((e) => e.toLowerCase()))].filter((e) => !hmeSet.has(e)).slice(0, 6) };
}

async function createHme(url, hme) {
  const host = hostOf(url).replace(/^www\./, '');
  const address = hme || await icloud.nextCandidate();
  const email = await icloud.reserve(address, host, `Created for ${host} with Honey Crisp`);
  log('hide my email: created one');
  return { email };
}

// Signing in to iCloud.com without leaving the page: a small window over the current one. When the
// session appears, the window closes, an address is created, and it goes where the user asked for it:
// into the email box they clicked, or the popup's new-password view.
let signIn = null; // { windowId, timer, started, done }
async function hmeSignIn(url, target, sender) {
  if (signIn) {
    await chrome.windows.update(signIn.windowId, { focused: true }).catch(() => {});
    signIn.target = target; signIn.url = url; signIn.tab = sender.tab;
    return { opened: true };
  }
  icloud.retrySignIn();
  if (await icloud.check({ quietly: true }).catch(() => false)) { finishSignIn({ url, target, tab: sender.tab, frameId: sender.frameId }); return { opened: false }; }
  const parent = sender.tab ? await chrome.windows.get(sender.tab.windowId).catch(() => null) : await chrome.windows.getLastFocused().catch(() => null);
  const width = 520, height = 720;
  const pos = parent ? { left: Math.max(0, Math.round(parent.left + (parent.width - width) / 2)), top: Math.max(0, Math.round(parent.top + 60)) } : {};
  const win = await chrome.windows.create({ url: 'https://www.icloud.com/', type: 'popup', width, height, ...pos });
  signIn = { windowId: win.id, url, target, tab: sender.tab, frameId: sender.frameId, started: Date.now() };
  log('icloud sign-in window opened');
  const poll = async () => {
    if (!signIn || signIn.windowId !== win.id) return;
    if (Date.now() - signIn.started > 15 * 60000) return endSignIn('timed out');
    if (await icloud.check({ quietly: true }).catch(() => false)) {
      const s = signIn;
      endSignIn('signed in');
      chrome.windows.remove(win.id).catch(() => {});
      return finishSignIn(s);
    }
    signIn.timer = setTimeout(poll, 2500);
  };
  signIn.timer = setTimeout(poll, 4000);
  return { opened: true };
}
function endSignIn(why) {
  if (!signIn) return;
  clearTimeout(signIn.timer);
  log('icloud sign-in window:', why);
  signIn = null;
}
chrome.windows.onRemoved.addListener((id) => { if (signIn?.windowId === id) endSignIn('closed'); });

async function finishSignIn({ url, target, tab, frameId }) {
  if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  if (target === 'popup') return openPopup('new-hme');
  if (target === 'settings') return chrome.runtime.sendMessage({ type: 'icloudSignedIn' }).catch(() => {});
  if (!tab) return;
  let msg;
  try {
    // The site may already have an address (made before the session lapsed): use it, don't add one.
    const [had] = icloud.forSite(await icloud.list({ fresh: true }), hostOf(url));
    msg = { type: 'hmeReady', ...(had ? { email: had.hme } : await createHme(url)) };
  }
  catch (e) { msg = { type: 'hmeReady', error: e.message }; }
  chrome.tabs.sendMessage(tab.id, msg, { frameId: frameId ?? 0 }).catch(() => {});
}

// Search from the popup. The helper only looks up whole domains, so a bare word like "github" also
// tries the common endings. Each result keeps its own site, for the follow-up password request.
const SEARCH_TLDS = ['com', 'org', 'net', 'io', 'dev', 'app', 'co', 'ai', 'me', 'us', 'co.uk'];
async function searchLogins(query) {
  const q = String(query || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  if (!q) return { logins: [] };
  const hosts = q.includes('.') ? [q] : [q, ...SEARCH_TLDS.map((t) => `${q}.${t}`)];
  const seen = new Set();
  const results = [];
  const lists = await Promise.all(hosts.map((h) => lookupLogins(h).then((es) => es.map((e) => ({ e, h })), () => [])));
  for (const { e, h } of lists.flat()) {
    const site = e.sites?.[0] || h;
    const k = `${e.USR}|${site}`;
    if (seen.has(k)) continue;
    seen.add(k);
    siteCache.set(`${hostOf(`https://${site}`)}|${e.USR}`, site);
    results.push({ username: e.USR || '', site, title: e.customTitle || '' });
  }
  trace('search', q, 'tried', hosts.length, 'hosts, found', results.length);
  rememberEmails(results.map((r) => r.username), 0).catch(() => {});
  return { state: 'ready', logins: results };
}

// Logins we've just filled, checked or saved, so a submit doesn't ask Passwords for the password
// again (each request can mean another Touch ID). Matched on site + password, not user name: sites
// change case, trim, or take the user name on an earlier page. Only salted hashes, in
// storage.session (memory only, survives the worker restarting, gone when the browser quits), 30 minutes.
const KNOWN_MS = 30 * 60000;
const siteOf = (url) => hostOf(url).replace(/^www\./, '');
async function knownState() {
  let { pwKnown } = await chrome.storage.session.get('pwKnown');
  if (!pwKnown?.salt) pwKnown = { salt: [...crypto.getRandomValues(new Uint8Array(16))].join('.'), list: [] };
  pwKnown.list = pwKnown.list.filter((x) => Date.now() - x.at < KNOWN_MS);
  return pwKnown;
}
async function pwHash(salt, url, password) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${siteOf(url)}|${password}`));
  return btoa(String.fromCharCode(...new Uint8Array(d)));
}
async function remember(url, password) {
  if (password == null || password === '') return;
  const k = await knownState();
  const h = await pwHash(k.salt, url, password);
  k.list = [...k.list.filter((x) => x.h !== h), { h, at: Date.now() }].slice(-50);
  await chrome.storage.session.set({ pwKnown: k });
}
async function isKnown(url, password) {
  const k = await knownState();
  const h = await pwHash(k.salt, url, password);
  return k.list.some((x) => x.h === h);
}

async function getPassword(url, username) {
  const host = hostOf(url);
  if (!siteCache.has(`${host}|${username}`)) await getLogins(url);
  const site = siteCache.get(`${host}|${username}`) || host;
  const data = await secure(Cmd.GetPassword4LoginName, 'CmdGetPassword4LoginName', { ACT: Act.Search, URL: site, USR: username }, { url: site });
  const entries = data.Entries || [];
  const e = entries.find((x) => x.USR === username && (x.sites || []).includes(site)) || entries.find((x) => x.USR === username) || entries[0];
  if (!e) throw new Error('Password not found');
  remember(url, e.PWD).catch(() => {});
  return { username: e.USR, password: e.PWD };
}

async function getCodes(url, frameURLs) {
  const data = await secure(Cmd.GetOneTimeCodes, 'CmdGetOneTimeCodes', { ACT: Act.GhostSearch, TYPE: 'oneTimeCodes', frameURLs: frameURLs || [url] });
  const now = Date.now();
  // When RequiresUserAuthenticationToFill is set, entries come without a code; the code is
  // fetched with DidFillOneTimeCode when the user picks one (that's when macOS may ask for Touch ID).
  return (data.Entries || []).filter((c) => c.code || c.username || c.domain).map((c) => ({
    code: c.code ? String(c.code) : '',
    needsFetch: !c.code,
    username: c.username || '',
    domain: c.domain || '',
    source: c.source || 'totp',
    label: c.source === 'totp' ? [c.username, c.domain].filter(Boolean).join(' · ') : c.source === 'sms' ? 'From Messages' : c.source === 'email' ? 'From Mail' : '',
    // The helper doesn't send validity; TOTP codes roll over on 30 s boundaries.
    period: 30,
    expiresAt: c.source === 'totp' ? Math.ceil((now + 1) / 30000) * 30000 : null,
  }));
}

// Apple's extension sends saves with the real tab and frame: the helper ties its save prompt to them.
async function saveLogin(url, username, password, tab = {}) {
  const host = new URL(/^https?:/.test(url) ? url : `https://${url}`).host;
  if (!username && !capabilities.canSaveAccountWithEmptyUserName) throw new Error('A user name is required');
  await secure(Cmd.SetPassword4LoginName_URL, 'CmdNewAccount4URL', {
    ACT: Act.MaybeAdd, URL: '', USR: '', PWD: '', NURL: host, NUSR: username, NPWD: password,
  }, tab.tabId != null ? { tabId: tab.tabId, frameId: tab.frameId || 0 } : {}, 2500).catch((e) => { if (/did not answer/.test(e.message)) return {}; throw e; }); // the helper may not reply to saves
  siteCache.clear();
}

function addTotp(uri, url) {
  if (!capabilities.scanForOTPURI) throw new Error('This version of Passwords can\'t add codes from the browser');
  post({ cmd: Cmd.LaunchPasswordsApp, setUpTOTPPageURL: hostOf(url) || '', setUpTOTPURI: uri });
}

// Passwords for a new-account field: the user's saved options for the site, else the page's rules,
// else Safari style. See lib/pwgen.js.
const optionsKey = (url) => (url ? hostOf(url).replace(/^www\./, '') : '');
async function pwOptionsFor(url) {
  const host = optionsKey(url);
  const { pwOptions = {} } = await chrome.storage.local.get('pwOptions');
  return host ? pwOptions[host] || null : null;
}
async function generatePassword(url, page) {
  return generatePw({ custom: url ? await pwOptionsFor(url) : null, page, known: await knownRulesFor(url) });
}

// Apple's list of password rules for sites that don't publish them (lib/password-rules.json).
// Keys are domains; a lookup walks up from the host (login.example.co.uk -> example.co.uk).
let knownRules = null;
async function knownRulesFor(url) {
  const host = url ? hostOf(url).replace(/^www\./, '') : '';
  if (!host) return null;
  knownRules ??= await fetch(chrome.runtime.getURL('lib/password-rules.json')).then((r) => r.json()).catch(() => ({}));
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join('.');
    if (knownRules[d]?.['password-rules']) return { rules: knownRules[d]['password-rules'], domain: d };
  }
  return null;
}

// Passwords shows its save dialog for local http pages (localhost, 127.0.0.1) but stores nothing when
// you click Save (see docs/PROTOCOL.md section 9). There, open Passwords' own "new password" sheet
// for the site instead, with the password on the clipboard.
function isLocalHttp(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:') return false;
    const h = u.hostname;
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\./.test(h)
      || /^(10|192\.168)\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /\.(local|test|lan|home\.arpa)$/.test(h);
  } catch { return false; }
}
function openNewPasswordSheet(url) {
  post({ cmd: Cmd.LaunchPasswordsApp, newPasswordWithSuggestedURL: url });
}
// tabId -> { url, username, password, at }: a login from a local page waiting for "Save in Passwords…".
// Kept in memory only, and only for a minute.
const localOffers = new Map();
function takeOffer(tabId, url) {
  const o = localOffers.get(tabId);
  if (!o || Date.now() - o.at > 60000 || hostOf(o.url) !== hostOf(url)) return null;
  return o;
}

// ---------- saving after a form submit ----------
// The helper shows its own macOS save/update prompt for every save request, so there is no
// in-page prompt: skip unchanged logins and hand the rest straight to the helper.
// One at a time, so two reports of the same submit (frames, Enter plus submit) check Passwords once.
let captureChain = Promise.resolve();
function onCapture(m, sender) {
  const run = captureChain.then(() => captureOne(m, sender));
  captureChain = run.catch(() => {});
  return run;
}
async function captureOne({ url, username, password, isNew }, sender) {
  if (!paired || !password) return;
  // Just filled or already checked: unchanged, and no need to ask Passwords (and Touch ID) again.
  if (await isKnown(url, password).catch(() => false)) return trace('capture: unchanged (just filled), not saving');
  try {
    const logins = await getLogins(url);
    const match = logins.find((l) => l.username === username);
    if (match) {
      const { password: current } = await getPassword(url, username); // remembers it, see known
      if (current === password) return trace('capture: unchanged, not saving');
    } else if (!isNew && !username && logins.length) return trace('capture: no user name, skipping');
  } catch (e) { log('capture lookup failed:', e.message); }
  if (isLocalHttp(url)) {
    trace('capture: local http page, offering the Passwords sheet', { site: hostOf(url), hasUser: !!username });
    if (sender?.tab?.id != null) localOffers.set(sender.tab.id, { url, username, password, at: Date.now() });
    return { offer: true };
  }
  await remember(url, password).catch(() => {});
  trace('capture: sending save', { site: hostOf(url), hasUser: !!username, isNew, tabId: sender?.tab?.id });
  await saveLogin(url, username, password, { tabId: sender?.tab?.id, frameId: sender?.frameId }).catch((e) => log('save failed:', e.message));
}

// ---------- toolbar ----------
function setIcon() {
  chrome.action.setBadgeText({ text: paired ? '' : '!' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: '#8e8e93' }).catch(() => {});
  chrome.action.setTitle({ title: paired ? 'Honey Crisp' : 'Honey Crisp — click to connect' }).catch(() => {});
}

async function openPopup(mode) {
  try {
    if (!mode) { await chrome.action.openPopup(); return; }
  } catch { /* fall through to a window */ }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const q = new URLSearchParams({ window: '1', tabUrl: tab?.url || '', tabId: String(tab?.id ?? '') });
  if (mode) q.set('mode', mode);
  await chrome.windows.create({ url: chrome.runtime.getURL(`popup/popup.html?${q}`), type: 'popup', width: 380, height: 580 });
}

// ---------- message API ----------
const handlers = {
  status: async () => {
    await hello();
    if (paired) chrome.storage.local.set({ everPaired: true }); // already paired before this version
    let { everPaired = false } = await chrome.storage.local.get('everPaired');
    return { state: state(), capabilities, message: lastError, everPaired, pinAge: pairing ? Date.now() - pairing.at : null };
  },
  pairStart: () => pairStart(),
  pairPin: ({ pin }) => pairPin(String(pin)),
  logins: async ({ url }) => ({ state: 'ready', logins: await getLogins(url) }),
  password: ({ url, username }) => getPassword(url, username),
  codes: async ({ url }, sender) => {
    const frameURLs = sender.tab && sender.frameId ? [url, sender.tab.url] : [url];
    return { state: 'ready', codes: await getCodes(url, frameURLs) };
  },
  // Returns a fresh code for the picked entry (the helper's answer to DidFillOneTimeCode).
  didFillCode: async ({ code, url }, sender) => {
    if (code?.source && code.source !== 'totp') return { code: code.code };
    const frameURLs = sender.tab && sender.frameId ? [url, sender.tab.url] : [url];
    const data = await secure(Cmd.DidFillOneTimeCode, 'CmdDidFillOneTimeCode', { ACT: Act.Search, TYPE: 'oneTimeCodes', frameURLs, username: code?.username || '' });
    const entries = (data.Entries || []).filter((e) => e.code);
    const match = entries.find((e) => e.username === code?.username && (!code?.domain || e.domain === code.domain)) || entries[0];
    if (!match && !code?.code) throw new Error('Passwords did not return a code');
    return { code: match ? String(match.code) : code.code };
  },
  generatePassword: async ({ url, page, custom }) => (custom !== undefined ? generatePw({ custom, page, known: await knownRulesFor(url) }) : generatePassword(url, page)),
  debug: ({ line }) => { trace(String(line).slice(0, 400)); return {}; },
  newLogin: async ({ url, username, password, tabId, viaSheet }) => {
    if (viaSheet || isLocalHttp(url)) { openNewPasswordSheet(url); return { ok: true, sheet: true }; }
    await saveLogin(url, username, password, { tabId });
    return { ok: true };
  },
  capture: (m, sender) => onCapture(m, sender).then((r) => r || {}),
  // A local page asks, after loading, whether a login from it is waiting to be saved.
  takeOffer: ({ url }, sender) => {
    const o = sender.tab && takeOffer(sender.tab.id, url);
    return o ? { offer: true, username: o.username } : {};
  },
  dropOffer: (_m, sender) => { localOffers.delete(sender.tab?.id); return {}; },
  // "Save in Passwords…": open the sheet and hand back the password for the clipboard.
  saveViaSheet: ({ url }, sender) => {
    const o = sender.tab && takeOffer(sender.tab.id, url);
    if (!o) throw new Error('Nothing to save any more');
    localOffers.delete(sender.tab.id);
    openNewPasswordSheet(o.url);
    return { password: o.password, username: o.username };
  },
  openNewPasswordSheet: ({ url }) => { openNewPasswordSheet(url); return {}; },
  search: ({ query }) => searchLogins(query),
  emailSuggestions: ({ url }) => emailSuggestions(url),
  createHme: ({ url, hme }) => createHme(url, hme),
  rememberEmails: ({ emails }) => rememberEmails(emails || []).then(() => ({})),
  openICloud: async () => { icloud.retrySignIn(); await chrome.tabs.create({ url: 'https://www.icloud.com/' }); return {}; },
  hmeSignIn: ({ url, target }, sender) => hmeSignIn(url, target || 'page', sender),
  // Settings and popup: all addresses, or the current site's.
  hmeList: async ({ fresh, url }) => {
    try {
      const r = await icloud.list({ fresh: !!fresh });
      const items = (url ? icloud.forSite(r, hostOf(url)) : r.hmeEmails || []).map((e) => ({
        id: e.anonymousId, email: e.hme, label: e.label || '', note: e.note || '', domain: e.domain || '',
        active: e.isActive !== false, created: e.createTimestamp || 0,
      }));
      return { state: 'ready', items, forwardTo: r.selectedForwardTo || r.forwardToEmails?.[0] || '' };
    } catch (e) { return { state: e.state || 'error', error: e.message, items: [] }; }
  },
  hmeUpdate: async ({ id, label, note }) => { await icloud.updateLabel(id, label, note); return {}; },
  hmeSetActive: async ({ id, active }) => { await (active ? icloud.reactivate(id) : icloud.deactivate(id)); return {}; },
  hmeDelete: async ({ id }) => { await icloud.remove(id); return {}; },
  pwOptions: async ({ url }) => ({ options: await pwOptionsFor(url) }),
  setPwOptions: async ({ url, options }) => {
    const host = optionsKey(url);
    if (!host) throw new Error('No website');
    const { pwOptions = {} } = await chrome.storage.local.get('pwOptions');
    if (options) pwOptions[host] = options; else delete pwOptions[host];
    await chrome.storage.local.set({ pwOptions });
    return {};
  },
  addTotp: ({ uri, url }) => { addTotp(uri, url); return { ok: true, message: 'Sent to Passwords. Confirm the account in the sheet that opens.' }; },
  openApp: async ({ url }) => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const u = url || tab?.url || '';
    post({ cmd: Cmd.LaunchPasswordsApp, ...(/^https?:/.test(u) ? { searchQueryURL: u } : {}) });
    return {};
  },
  openPopup: ({ mode }) => openPopup(mode).then(() => ({})),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const h = handlers[msg?.type];
  if (!h) return false;
  Promise.resolve()
    .then(() => h(msg, sender))
    .then((r) => reply(r || {}), (e) => { log('error in', msg.type, e.message); reply(e.state ? { state: e.state, error: e.message } : { error: e.message }); });
  return true;
});

// ---------- context menu / shortcuts ----------
chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'scan-qr', title: 'Add verification code from QR on this page', contexts: ['page', 'image'] });
    chrome.contextMenus.create({ id: 'new-login', title: 'New password for this site…', contexts: ['page', 'editable'] });
  });
  // Re-inject into open tabs so it works without reloading them.
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content/early.js', 'content/content.js'] }).catch(() => {});
  }
});
chrome.contextMenus.onClicked.addListener((info) => openPopup(info.menuItemId === 'scan-qr' ? 'otp' : 'new'));
chrome.commands.onCommand.addListener((c) => c === 'scan-qr' && openPopup('otp'));

chrome.tabs.onActivated.addListener(({ tabId }) => { if (paired) try { post({ cmd: Cmd.TabEvent, tabId, event: 1 }); } catch {} });
chrome.tabs.onRemoved.addListener((tabId) => {
  localOffers.delete(tabId);
  if (paired) try { post({ cmd: Cmd.TabEvent, tabId, event: 0 }); } catch {}
});

// The browser's own password manager competes with this one (save bubbles, its own fill menu); turn it off.
function quietBrowserPasswordManager() {
  chrome.privacy.services.passwordSavingEnabled.set({ value: false }, () => {
    if (chrome.runtime.lastError) log('could not turn off browser password saving:', chrome.runtime.lastError.message);
  });
}
chrome.runtime.onStartup.addListener(quietBrowserPasswordManager);
quietBrowserPasswordManager();

icloud.setSignedOutLogger((m) => log(m));
icloud.installHeaderRule().catch((e) => log('could not set up iCloud requests:', e.message));

// Keep the iCloud.com session in use so it doesn't lapse between sign-ups.
chrome.alarms.create('icloud-keepalive', { delayInMinutes: 1, periodInMinutes: 45 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'icloud-keepalive') return;
  const r = await icloud.keepAlive();
  trace('icloud keep-alive:', r);
});

// Connect immediately. An open native port keeps this worker alive, so the pairing
// survives instead of asking for a new PIN every time the worker is evicted.
setIcon();
connect();
