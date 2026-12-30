// Settings page. Simple preferences live in chrome.storage.local and are read here directly;
// Hide My Email goes through the background worker, which holds the iCloud session.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: e.message }));
const store = chrome.storage.local;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const params = new URLSearchParams(location.search);

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 1800);
}
const copy = (text, what) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied`), () => toast('Couldn\'t copy'));

$('version').textContent = `Version ${chrome.runtime.getManifest?.().version || ''} · for Chrome and Brave on macOS`;

// ---------- switches ----------
async function bindSwitch(id, key, dflt, after) {
  const v = (await store.get(key))[key];
  $(id).checked = v ?? dflt;
  after?.($(id).checked);
  $(id).onchange = async () => { await store.set({ [key]: $(id).checked }); after?.($(id).checked); toast('Saved'); };
}
bindSwitch('hmeEnabled', 'hmeEnabled', true, (on) => { $('icloudRow').hidden = !on; $('hmeCard').hidden = !on || !hmeLoaded; if (on && !hmeLoaded) loadHme(); });
bindSwitch('quietFields', 'quietFields', true, (on) => { $('exceptionsRow').hidden = !on; });
bindSwitch('debug', 'debug', false);

// ---------- Hide My Email ----------
let hme = [];
let hmeLoaded = false;
let filter = 'active';
async function loadHme(fresh = false) {
  const r = await send({ type: 'hmeList', fresh });
  $('icloudSignIn').hidden = r.state !== 'signedOut';
  if (r.state === 'signedOut') {
    $('icloudState').textContent = 'Signed out. Sign in to see and create addresses.';
    $('hmeCard').hidden = true;
    return;
  }
  if (r.state !== 'ready') { $('icloudState').textContent = r.error || 'Couldn\'t reach iCloud'; return; }
  hmeLoaded = true;
  hme = r.items.sort((a, b) => b.created - a.created);
  const n = hme.filter((e) => e.active).length;
  $('icloudState').textContent = `Signed in · ${n} active address${n === 1 ? '' : 'es'}${r.forwardTo ? ` · forwarding to ${r.forwardTo}` : ''}`;
  $('hmeCard').hidden = !$('hmeEnabled').checked;
  renderHme();
}

function renderHme() {
  const q = $('hmeSearch').value.trim().toLowerCase();
  const shown = hme.filter((e) => (filter === 'all' || (filter === 'active') === e.active)
    && (!q || [e.email, e.label, e.note, e.domain].some((v) => v.toLowerCase().includes(q))));
  $('hmeEmpty').hidden = shown.length > 0;
  $('hmeList').innerHTML = '';
  for (const e of shown.slice(0, 200)) {
    const li = document.createElement('li');
    li.className = e.active ? '' : 'off';
    const when = e.created ? new Date(e.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    li.innerHTML = `
      <div class="av hme"><svg viewBox="0 0 16 16" width="15" height="15"><path fill="currentColor" d="M2 3.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zm.4 1.3L8 8.6l5.6-3.8H2.4zM2.2 6v5.2h11.6V6L8 9.9 2.2 6z"/></svg></div>
      <div class="t">
        <div class="a">${esc(e.email)}</div>
        <div class="b"><span class="lbl">${esc(e.label || e.domain || 'No label')}</span>${when ? ` · ${esc(when)}` : ''}${e.active ? '' : ' · <span class="tag">Inactive</span>'}</div>
      </div>
      <div class="acts">
        <button data-a="copy" title="Copy address">Copy</button>
        <button data-a="label" title="Change the label">Rename</button>
        ${e.active ? '<button data-a="off" title="Stop forwarding mail">Deactivate</button>'
          : '<button data-a="on">Reactivate</button><button data-a="del" class="danger">Delete</button>'}
      </div>`;
    li.querySelector('[data-a="copy"]').onclick = () => copy(e.email, 'Address');
    li.querySelector('[data-a="label"]').onclick = () => editLabel(li, e);
    const act = async (a) => {
      li.classList.add('busy');
      const r = a === 'del' ? await send({ type: 'hmeDelete', id: e.id }) : await send({ type: 'hmeSetActive', id: e.id, active: a === 'on' });
      if (r.error) { li.classList.remove('busy'); return toast(r.error); }
      toast(a === 'del' ? 'Deleted' : a === 'on' ? 'Reactivated' : 'Deactivated');
      loadHme(true);
    };
    li.querySelector('[data-a="off"]')?.addEventListener('click', () => {
      if (confirm(`Deactivate ${e.email}?\n\nMail sent to it will stop reaching you. You can reactivate it later.`)) act('off');
    });
    li.querySelector('[data-a="on"]')?.addEventListener('click', () => act('on'));
    li.querySelector('[data-a="del"]')?.addEventListener('click', () => {
      if (confirm(`Delete ${e.email} for good?\n\nThis can't be undone, and the address can't be used again.`)) act('del');
    });
    $('hmeList').append(li);
  }
}

function editLabel(li, e) {
  const lbl = li.querySelector('.b');
  const form = document.createElement('form');
  form.className = 'inline';
  form.innerHTML = `<input value="${esc(e.label)}" placeholder="example.com" spellcheck="false"><button class="btn">Save</button><button type="button" class="btn subtle">Cancel</button>`;
  lbl.replaceWith(form);
  const input = form.querySelector('input');
  input.focus();
  input.select();
  form.querySelector('[type="button"]').onclick = renderHme;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const r = await send({ type: 'hmeUpdate', id: e.id, label: input.value.trim(), note: e.note });
    if (r.error) return toast(r.error);
    toast('Label saved');
    loadHme(true);
  };
}

$('hmeSearch').oninput = renderHme;
for (const b of $('hmeFilter').querySelectorAll('button')) {
  b.onclick = () => {
    filter = b.dataset.f;
    $('hmeFilter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    renderHme();
  };
}
$('icloudSignIn').onclick = () => send({ type: 'hmeSignIn', target: 'settings' });
chrome.runtime.onMessage.addListener((m) => { if (m?.type === 'icloudSignedIn') { toast('Signed in to iCloud'); loadHme(true); } });
if (params.get('q')) $('hmeSearch').value = params.get('q');

// ---------- sites where the browser's suggestions stay on ----------
async function renderExceptions() {
  const { quietExceptions = [] } = await store.get('quietExceptions');
  $('exceptions').innerHTML = quietExceptions.length ? '' : '<span class="muted small">None</span>';
  for (const h of quietExceptions) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${esc(h)}<button title="Remove">×</button>`;
    chip.querySelector('button').onclick = async () => {
      await store.set({ quietExceptions: quietExceptions.filter((x) => x !== h) });
      renderExceptions();
    };
    $('exceptions').append(chip);
  }
}
$('addException').onsubmit = async (ev) => {
  ev.preventDefault();
  const h = $('exceptionInput').value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  if (!h || !h.includes('.')) return toast('Type a site, like example.com');
  const { quietExceptions = [] } = await store.get('quietExceptions');
  if (!quietExceptions.includes(h)) await store.set({ quietExceptions: [...quietExceptions, h].sort() });
  $('exceptionInput').value = '';
  renderExceptions();
};

// ---------- remembered emails ----------
async function renderEmails() {
  const { emails = {} } = await store.get('emails');
  const list = Object.entries(emails).sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last);
  $('emailsEmpty').hidden = list.length > 0;
  $('clearEmails').hidden = !list.length;
  $('emailList').innerHTML = '';
  for (const [e] of list) {
    const li = document.createElement('li');
    li.innerHTML = `<div class="av">${esc(e[0].toUpperCase())}</div><div class="t"><div class="a">${esc(e)}</div></div><div class="acts"><button title="Forget this email">Forget</button></div>`;
    li.querySelector('button').onclick = async () => {
      const { emails: cur = {} } = await store.get('emails');
      delete cur[e];
      await store.set({ emails: cur });
      renderEmails();
    };
    $('emailList').append(li);
  }
}
$('clearEmails').onclick = async () => {
  if (!confirm('Forget all remembered emails? Addresses from Hide My Email and Passwords will come back as you use them.')) return;
  await store.set({ emails: {} });
  renderEmails();
};

// ---------- per-site password options ----------
async function renderPw() {
  const { pwOptions = {} } = await store.get('pwOptions');
  const list = Object.entries(pwOptions).sort((a, b) => a[0].localeCompare(b[0]));
  $('pwEmpty').hidden = list.length > 0;
  $('pwList').innerHTML = '';
  for (const [host, o] of list) {
    const sets = [o.upper && 'A–Z', o.lower && 'a–z', o.digit && '0–9', o.special && `symbols ${o.specialChars || ''}`].filter(Boolean).join(', ');
    const li = document.createElement('li');
    li.innerHTML = `<div class="av key">⚙︎</div><div class="t"><div class="a">${esc(host)}</div><div class="b">${esc(o.length)} characters · ${esc(sets)}</div></div><div class="acts"><button title="Go back to the site's own rules">Reset</button></div>`;
    li.querySelector('button').onclick = async () => {
      const { pwOptions: cur = {} } = await store.get('pwOptions');
      delete cur[host];
      await store.set({ pwOptions: cur });
      toast(`${host} uses its own rules again`);
      renderPw();
    };
    $('pwList').append(li);
  }
}

// ---------- log ----------
const readLog = async () => (await store.get('debugLog')).debugLog || '(empty)';
$('showLog').onclick = async () => {
  const open = $('log').hidden;
  $('log').hidden = !open;
  $('showLog').textContent = open ? 'Hide' : 'Show';
  if (open) { $('log').textContent = await readLog(); $('log').scrollTop = $('log').scrollHeight; }
};
$('copyLog').onclick = async () => copy(await readLog(), 'Log');

chrome.storage.onChanged.addListener((c) => {
  if (c.emails) renderEmails();
  if (c.pwOptions) renderPw();
  if (c.quietExceptions) renderExceptions();
});
renderExceptions();
renderEmails();
renderPw();
