// Stub of the extension APIs for checking options.html in a normal tab (fake data, UI only).
const data = {
  emails: { 'me@example.com': { n: 5, last: 2 }, 'work@example.org': { n: 2, last: 1 } },
  pwOptions: { 'oldbank.com': { length: 12, upper: true, lower: true, digit: true, special: false, specialChars: '' } },
  quietExceptions: ['figma.com'],
  debugLog: '21:16:26.738 paired\n21:20:01.002 icloud sign-in window: signed in',
};
const now = Date.now();
let hme = [
  { id: 'a1', email: 'quiet_frog_42@icloud.com', label: 'example.com', note: '', domain: '', active: true, created: now - 864e5 },
  { id: 'a2', email: 'old.alias_9x@icloud.com', label: '127.0.0.1', note: '', domain: '', active: true, created: now - 30 * 864e5 },
  { id: 'a3', email: 'spare_lamp_3@icloud.com', label: 'newsletter.io', note: '', domain: '', active: false, created: now - 90 * 864e5 },
];
const listeners = [];
const signedOut = new URLSearchParams(location.search).has('signedout');
window.__log = [];
window.chrome = {
  runtime: {
    getManifest: () => ({ version: '0.7.0' }),
    onMessage: { addListener() {} },
    sendMessage: async (m) => {
      window.__log.push(m);
      if (m.type === 'hmeList') return signedOut ? { state: 'signedOut', items: [] } : { state: 'ready', items: hme.map((e) => ({ ...e })), forwardTo: 'me@example.com' };
      if (m.type === 'hmeSetActive') { hme.find((e) => e.id === m.id).active = m.active; return {}; }
      if (m.type === 'hmeDelete') { hme = hme.filter((e) => e.id !== m.id); return {}; }
      if (m.type === 'hmeUpdate') { hme.find((e) => e.id === m.id).label = m.label; return {}; }
      return {};
    },
  },
  storage: {
    local: {
      get: async (k) => (typeof k === 'string' ? { [k]: data[k] } : Object.fromEntries(k.map((x) => [x, data[x]]))),
      set: async (o) => { Object.assign(data, o); const c = Object.fromEntries(Object.keys(o).map((k) => [k, { newValue: o[k] }])); listeners.forEach((f) => f(c)); },
    },
    onChanged: { addListener: (f) => listeners.push(f) },
  },
};
window.confirm = () => true;
