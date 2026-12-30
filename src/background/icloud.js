// iCloud Hide My Email, through iCloud.com's own web API (the one www.icloud.com uses).
// It's private and undocumented: Apple can change it at any time. It works when the user is
// signed in to icloud.com in this browser; the requests carry that session's cookies.
// Endpoints as used by github.com/dedoussis/icloud-hide-my-email-browser-extension (MIT).

const SETUP = 'https://setup.icloud.com/setup/ws/1';

// iCloud only answers requests whose Origin is www.icloud.com. Rewrite the header, but only for
// requests that don't come from a tab (this service worker), so web pages can't borrow it.
const RULE_ID = 4201;
export async function installHeaderRule() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: 'https://www.icloud.com' },
          { header: 'Referer', operation: 'set', value: 'https://www.icloud.com/' },
        ],
      },
      condition: { requestDomains: ['icloud.com'], resourceTypes: ['xmlhttprequest', 'other'], tabIds: [chrome.tabs.TAB_ID_NONE] },
    }],
  });
}

let onSignedOut = null;
export const setSignedOutLogger = (f) => { onSignedOut = f; };
export const retrySignIn = () => { signedOutAt = 0; };

export class SignedOutError extends Error {
  constructor() { super('Sign in to iCloud.com in this browser to use Hide My Email'); this.state = 'signedOut'; }
}

let base = null;        // premiummailsettings URL, from /validate
let listCache = null;   // { at, result }
let signedOutAt = 0;    // don't ask iCloud again on every focus while signed out
let candidate = null;   // { hme, at }: generated but not reserved yet, reused until taken

let quiet = false;       // set while polling for a sign-in, so each miss isn't logged

async function call(method, url, data) {
  if (Date.now() - signedOutAt < 20000) throw new SignedOutError();
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'include',
      headers: data ? { 'Content-Type': 'text/plain' } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch (e) { throw new Error(`Couldn't reach iCloud (${e.message})`); }
  if (res.status === 401 || res.status === 421 || res.status === 403) {
    base = null;
    signedOutAt = Date.now();
    if (!quiet) reportSignedOut(`iCloud ${new URL(url).pathname} answered ${res.status}`);
    throw new SignedOutError();
  }
  if (!res.ok) throw new Error(`iCloud answered ${res.status}`);
  return res.json();
}

let validating = null; // one /validate at a time; everyone waiting shares its answer
function service() {
  if (base) return Promise.resolve(base);
  validating ??= validate().finally(() => { validating = null; });
  return validating;
}
async function validate() {
  const r = await call('POST', `${SETUP}/validate`);
  const url = r?.webservices?.premiummailsettings?.url;
  if (!url) {
    if (r?.dsInfo) throw new Error('Hide My Email needs iCloud+');
    signedOutAt = Date.now();
    if (!quiet) reportSignedOut('iCloud /validate answered without a session');
    throw new SignedOutError();
  }
  base = url;
  chrome.storage.local.set({ icloudSeen: Date.now() });
  return base;
}

// Says whether the browser holds iCloud sign-in cookies at all, to tell "not signed in" apart
// from "signed in, but the cookies didn't reach our request". Names only, never values.
async function reportSignedOut(why) {
  let cookies = '';
  try {
    const all = await chrome.cookies.getAll({ domain: 'icloud.com' });
    const auth = all.filter((c) => /^X-APPLE-(WEBAUTH|DS-WEB)/i.test(c.name)).map((c) => c.name);
    cookies = auth.length ? `; browser has ${auth.join(', ')}` : '; browser has no iCloud sign-in cookies';
  } catch { /* no cookies permission */ }
  console.warn('[pwx]', why);
  onSignedOut?.(`${why}: treating as signed out${cookies}`);
}

// Asks iCloud afresh whether we're signed in. quietly: for polling while the user signs in.
export async function check({ quietly = false } = {}) {
  base = null;
  signedOutAt = 0;
  quiet = quietly;
  try { await service(); return true; }
  catch (e) { if (e instanceof SignedOutError) return false; throw e; }
  finally { quiet = false; }
}

// Keeps the iCloud.com session from lapsing for lack of use: each /validate refreshes its
// cookies. Only runs once we've seen a session, and stops asking while signed out.
export async function keepAlive() {
  const { icloudSeen } = await chrome.storage.local.get('icloudSeen');
  if (!icloudSeen) return 'never signed in';
  if (Date.now() - signedOutAt < 20000) return 'signed out';
  const ok = await check().catch(() => null);
  if (ok) await list({ fresh: true }).catch(() => {});
  // Signed out: stop checking in until the next sign-in (which sets icloudSeen again).
  if (ok === false) await chrome.storage.local.set({ icloudSeen: 0 });
  return ok ? 'refreshed' : ok === false ? 'signed out' : 'unreachable';
}

async function pms(method, path, data) {
  const r = await call(method, `${await service()}${path}`, data);
  if (r && r.success === false) throw new Error(r.error?.errorMessage || 'iCloud refused the request');
  return r?.result;
}

// { hmeEmails: [{ hme, label, domain, isActive, ... }], forwardToEmails: [...], selectedForwardTo }
export async function list({ fresh = false } = {}) {
  if (!fresh && listCache && Date.now() - listCache.at < 5 * 60000) return listCache.result;
  const result = await pms('GET', '/v2/hme/list');
  listCache = { at: Date.now(), result };
  return result;
}

// The last list we fetched, without going to the network.
export const cachedList = () => listCache?.result || null;

// An address to offer; not created until reserve().
export async function nextCandidate() {
  if (candidate && Date.now() - candidate.at < 10 * 60000) return candidate.hme;
  const r = await pms('POST', '/v1/hme/generate');
  candidate = { hme: r.hme, at: Date.now() };
  return candidate.hme;
}

export async function reserve(hme, label, note) {
  const r = await pms('POST', '/v1/hme/reserve', { hme, label, note });
  if (candidate?.hme === hme) candidate = null;
  listCache = null;
  return r?.hme?.hme || hme;
}

// Addresses already used for this site (Safari stores the domain; we and iCloud.com store a label).
export function forSite(result, host) {
  const h = host.replace(/^www\./, '');
  const root = h.split('.').slice(-2).join('.');
  return (result?.hmeEmails || []).filter((e) => e.isActive !== false && [e.domain, e.label].some((v) => {
    const s = String(v || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    return s && (s === h || s === root || s.endsWith(`.${root}`));
  }));
}

// Managing addresses (as iCloud.com's Hide My Email screen does). anonymousId identifies one.
async function change(path, body) {
  const r = await pms('POST', path, body);
  listCache = null;
  return r;
}
export const updateLabel = (anonymousId, label, note = '') => change('/v1/hme/updateMetaData', { anonymousId, label, note });
export const deactivate = (anonymousId) => change('/v1/hme/deactivate', { anonymousId });
export const reactivate = (anonymousId) => change('/v1/hme/reactivate', { anonymousId });
export const remove = (anonymousId) => change('/v1/hme/delete', { anonymousId });
