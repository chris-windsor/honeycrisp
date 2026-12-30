// Stub of the extension APIs for checking popup.html in a normal tab (fake data, UI only).
import { generate } from '../src/lib/pwgen.js';
const opts = {};
const reply = (msg) => {
  switch (msg.type) {
    case 'status': return new URLSearchParams(location.search).has('unpaired') ? (new URLSearchParams(location.search).has('stale') ? { state: 'awaitingPin', everPaired: true, pinAge: 120000 } : { state: 'needsPairing', everPaired: true }) : { state: 'ready' };
    case 'pairStart': return { ok: true };
    case 'logins': return { state: 'ready', logins: [{ username: 'chris@example.com', site: 'example.com' }] };
    case 'codes': return { state: 'ready', codes: [] };
    case 'search': return { state: 'ready', logins: /git/.test(msg.query) ? [{ username: 'octo', site: 'github.com' }, { username: 'work', site: 'github.com' }] : [] };
    case 'pwOptions': return { options: opts[msg.url] || null };
    case 'setPwOptions': opts[msg.url] = msg.options; return {};
    case 'generatePassword': return generate({ custom: msg.custom ?? opts[msg.url] ?? null, page: msg.page });
    case 'hmeList': return { state: 'ready', items: [{ id: 'a1', email: 'quiet_frog_42@icloud.com', label: 'example.com', active: true }] };
    case 'createHme': return { email: 'quiet_frog_42@icloud.com' };
    case 'newLogin': return { ok: true, sheet: !!msg.viaSheet };
    default: return {};
  }
};
window.__log = [];
window.chrome = {
  runtime: { getURL: (p) => '/src/' + p, sendMessage: async (m) => { window.__log.push(m.type); return reply(m); } },
  tabs: {
    query: async () => [{ id: 1, url: 'https://example.com/signup', windowId: 1 }],
    get: async () => ({ id: 1, url: 'https://example.com/signup' }),
    create: async (o) => window.__log.push('open ' + o.url),
    sendMessage: async (_id, m) => (m.type === 'pageRules' ? { rules: { passwordrules: 'required: upper; required: digit; allowed: lower; maxlength: 16', minLength: 0, maxLength: 0, pattern: '' } } : { ok: true }),
  },
  windows: { create: async () => {} },
  storage: { local: { get: async () => ({}) } },
};
