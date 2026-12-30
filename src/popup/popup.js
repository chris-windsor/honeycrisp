import { parseOtp, buildOtpUri, totp } from '../lib/otp.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ error: String(e.message || e) }));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const params = new URLSearchParams(location.search);
const standalone = params.has('window'); // opened as a window (screen scan), not the toolbar popup

let tab = null;
let siteUrl = '';
let codeTimer = 0;

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 1400);
}

async function copy(text, label) {
  await navigator.clipboard.writeText(text);
  toast(`${label} copied`);
}

function showView(id) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id;
  $('actions').hidden = id !== 'vMain';
  document.querySelector('header').hidden = id === 'vPair';
}

document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => { showView('vMain'); loadSite(); }));

// ---------- start ----------
async function init() {
  if (standalone && params.get('tabUrl')) {
    siteUrl = params.get('tabUrl');
    if (params.get('tabId')) tab = await chrome.tabs.get(+params.get('tabId')).catch(() => null);
  } else {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    siteUrl = tab?.url || '';
  }
  const host = hostOf(siteUrl);
  $('siteName').textContent = host || 'No website';
  if (host) $('favicon').src = `https://${host}/favicon.ico`;
  $('favicon').onerror = () => ($('favicon').style.visibility = 'hidden');

  const st = await send({ type: 'status' });
  if (st.state !== 'ready') return showPairing(st);

  if (params.get('mode') === 'otp') return openOtp(params.get('screen') === '1');
  if (params.get('mode') === 'new') { showView('vMain'); return $('goNew').click(); }
  if (params.get('mode') === 'new-hme') { showView('vMain'); await $('goNew').onclick(); return $('hmeBtn').click(); }
  showView('vMain');
  loadSite();
}

const hostOf = (u) => { try { const h = new URL(u).hostname; return /^https?:/.test(u) ? h.replace(/^www\./, '') : ''; } catch { return ''; } };

// ---------- pairing ----------
function showPairing(st) {
  showView('vPair');
  $('pairErr').textContent = '';
  if (st.state === 'unavailable') {
    $('pairMsg').textContent = st.message || 'The Passwords helper is not available. Check that iCloud Keychain is on in System Settings.';
    $('pairBtn').textContent = 'Retry';
    $('pairBtn').onclick = () => location.reload();
    return;
  }
  // A code asked for in the last minute is probably still on screen; anything older, ask for a fresh one.
  if (st.state === 'awaitingPin' && st.pinAge < 60000) return askPin();
  const start = async () => {
    $('pairBtn').disabled = true;
    const r = await send({ type: 'pairStart' });
    $('pairBtn').disabled = false;
    if (r.error) { $('pairMsg').textContent = 'Click Connect. A six-digit code appears in a macOS notification; type it here.'; $('pairBtn').textContent = 'Connect'; $('pairBtn').onclick = start; return ($('pairErr').textContent = r.error); }
    askPin();
  };
  $('pairBtn').onclick = start;
  // Paired before: the session just dropped, so skip the Connect step and ask macOS for a code now.
  if (st.everPaired || st.state === 'awaitingPin') {
    $('pairMsg').textContent = 'Reconnecting to Passwords…';
    $('pairBtn').textContent = 'Connecting…';
    start();
  }
}

function askPin() {
  $('pairMsg').textContent = 'Enter the six-digit code shown in the macOS notification.';
  $('pinRow').hidden = false;
  $('pairBtn').textContent = 'Verify';
  $('pairErr').innerHTML = '<a href="#" id="resend">Send a new code</a>';
  $('resend').onclick = async (e) => {
    e.preventDefault();
    $('pairErr').textContent = 'Sending…';
    const r = await send({ type: 'pairStart' });
    if (r.error) return ($('pairErr').textContent = r.error);
    $('pin').value = '';
    askPin();
  };
  const pin = $('pin');
  pin.focus();
  const submit = async () => {
    if (pin.value.length !== 6) return;
    $('pairBtn').disabled = true;
    const r = await send({ type: 'pairPin', pin: pin.value });
    $('pairBtn').disabled = false;
    if (r.error) { $('pairErr').innerHTML = `${esc(r.error)} · <a href="#" id="resend">Send a new code</a>`; $('resend').onclick = (e) => { e.preventDefault(); send({ type: 'pairStart' }).then(() => { pin.value = ''; askPin(); }); }; pin.select(); return; }
    location.reload();
  };
  pin.oninput = () => { pin.value = pin.value.replace(/\D/g, ''); if (pin.value.length === 6) submit(); };
  $('pairBtn').onclick = submit;
}

// ---------- main view ----------
const ICON = {user: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-5.5 6.5C2.5 12 5 10 8 10s5.5 2 5.5 4.5z"/></svg>`, pass: `<svg viewBox="0 0 16 16"><path fill="currentColor" fill-rule="evenodd" d="M10.5 1a4.5 4.5 0 0 0-4.3 5.8L1 12v3h3v-1.5h1.5V12H7l1.2-1.2A4.5 4.5 0 1 0 10.5 1zm1 2.2a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6z"/></svg>`, app: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M6 3h7v7h-1.5V5.6L4 13.1 2.9 12l7.5-7.5H6z"/></svg>`, fill: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M7.25 1.5h1.5v6.7l2.3-2.3 1.05 1.05L8 11.05 3.9 6.95 4.95 5.9l2.3 2.3zM2 12.5h12V14H2z"/></svg>`};
let searchSeq = 0;
async function loadSite(query) {
  const seq = ++searchSeq;
  if (query) {
    $('loginsTitle').textContent = `Search: ${query}`;
    const lr = await send({ type: 'search', query });
    if (seq !== searchSeq) return;
    if (lr.state && lr.state !== 'ready') return showPairing(lr);
    $('noLogins').textContent = lr.error || `No saved passwords found for “${query}”. Try the full domain, e.g. ${query.includes('.') ? query : `${query}.com`}.`;
    renderLogins((lr.logins || []).map((l) => ({ ...l, url: `https://${l.site}` })), '');
    renderCodes([], '');
    $('hmeBox').hidden = true;
    return;
  }
  $('noLogins').textContent = 'No saved passwords for this site.';
  const url = siteUrl;
  const host = hostOf(url);
  $('loginsTitle').textContent = 'Passwords';
  const [lr, cr] = await Promise.all([
    host ? send({ type: 'logins', url }) : { logins: [] },
    host ? send({ type: 'codes', url }) : { codes: [] },
  ]);
  if (seq !== searchSeq) return;
  if (lr.state && lr.state !== 'ready') return showPairing(lr);
  renderLogins(lr.logins || [], url);
  renderCodes(cr.codes || [], url);
  if (host) renderSiteHme(url, seq);
}

// Hide My Email addresses already used on this site (only when iCloud answers; no sign-in nagging here).
async function renderSiteHme(url, seq) {
  const { hmeEnabled = true } = await chrome.storage.local.get('hmeEnabled').catch(() => ({}));
  if (!hmeEnabled) return;
  const r = await send({ type: 'hmeList', url });
  if (seq !== searchSeq) return;
  const items = (r.items || []).filter((e) => e.active);
  $('hmeBox').hidden = !items.length;
  $('hmeSite').replaceChildren(...items.map((e) => {
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.innerHTML = `<div class="av hme"><svg viewBox="0 0 16 16" width="15" height="15"><path fill="currentColor" d="M2 3.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zm.4 1.3L8 8.6l5.6-3.8H2.4zM2.2 6v5.2h11.6V6L8 9.9 2.2 6z"/></svg></div><div class="t"><div class="a">${esc(e.email)}</div><div class="b">${esc(e.label || e.domain || hostOf(url))}</div></div><div class="acts"><button title="Copy address">⧉</button></div>`;
    li.onclick = () => copy(e.email, 'Address');
    return li;
  }));
  $('hmeManage').onclick = () => openSettings(`?q=${encodeURIComponent(hostOf(url).replace(/^www\./, ''))}`);
}

function openSettings(query = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${query}`) });
  if (!standalone) window.close();
}

function renderLogins(logins, url) {
  const ul = $('logins');
  ul.replaceChildren();
  $('noLogins').hidden = logins.length > 0;
  for (const l of logins) {
    const u = l.url || url;
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.innerHTML = `<div class="av">${esc((l.username || '?')[0].toUpperCase())}</div>
      <div class="t"><div class="a">${esc(l.username || '(no user name)')}</div><div class="b">${esc(l.site || hostOf(u))}</div></div>
      <div class="acts"><button data-a="user" title="Copy user name">${ICON.user}</button><button data-a="pass" title="Copy password">${ICON.pass}</button><button data-a="app" title="Open in Passwords (to edit or add notes)">${ICON.app}</button>${tab && hostOf(u) === hostOf(siteUrl) ? `<button data-a="fill" title="Fill">${ICON.fill}</button>` : ''}</div>`;
    const getPw = () => send({ type: 'password', url: u, username: l.username });
    li.addEventListener('click', async (e) => {
      const a = e.target.closest('button')?.dataset.a || (tab && hostOf(u) === hostOf(siteUrl) ? 'fill' : 'pass');
      if (a === 'user') return copy(l.username, 'User name');
      if (a === 'app') { await send({ type: 'openApp', url: `https://${l.site || hostOf(u)}` }); return toast('Opened in Passwords'); }
      const r = await getPw();
      if (r.error) return toast(r.error);
      if (a === 'pass') return copy(r.password, 'Password');
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'fillLogin', username: r.username ?? l.username, password: r.password }).catch(() => null);
      if (res?.ok) window.close();
      else copy(r.password, 'Password');
    });
    li.addEventListener('keydown', (e) => e.key === 'Enter' && li.click());
    ul.appendChild(li);
  }
}

function renderCodes(codes, url) {
  clearInterval(codeTimer);
  $('codesBox').hidden = !codes.length;
  const ul = $('codes');
  ul.replaceChildren();
  const rows = codes.map((c) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="av code">#</div><div class="t"><div class="a mono">${c.code ? esc(c.code) : 'Get code'}</div><div class="b">${esc(c.label || c.username || hostOf(url))}</div></div><svg class="ring" viewBox="0 0 20 20"></svg>`;
    li.addEventListener('click', async () => {
      let code = c.code;
      if (!code) {
        const r = await send({ type: 'didFillCode', code: c, url });
        if (!r.code) return toast(r.error || 'No code returned');
        code = r.code;
      }
      if (tab && hostOf(url) === hostOf(siteUrl)) {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'fillCode', code }).catch(() => null);
        if (res?.ok) { if (c.code) send({ type: 'didFillCode', code: c, url }); return window.close(); }
      }
      copy(code, 'Code');
    });
    ul.appendChild(li);
    return { li, c };
  });
  const tick = () => {
    const now = Date.now();
    for (const { li, c } of rows) {
      if (!c.expiresAt || !c.code) continue;
      const frac = Math.max(0, (c.expiresAt - now) / ((c.period || 30) * 1000));
      const C = 2 * Math.PI * 8;
      li.querySelector('.ring').innerHTML = `<circle cx="10" cy="10" r="8" fill="none" stroke="rgba(127,127,127,.25)" stroke-width="2.2"/><circle cx="10" cy="10" r="8" fill="none" stroke="${frac < 0.2 ? '#d70015' : '#2aa04e'}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - frac)}" transform="rotate(-90 10 10)"/>`;
      if (c.expiresAt <= now) { clearInterval(codeTimer); return loadSite($('search').value.trim() || undefined); }
    }
  };
  tick();
  codeTimer = setInterval(tick, 250);
}

let searchT = 0;
$('search').addEventListener('input', () => {
  clearTimeout(searchT);
  searchT = setTimeout(() => loadSite($('search').value.trim() || undefined), 250);
});

$('openApp').onclick = () => send({ type: 'openApp' });
$('openSettings').onclick = () => openSettings();

// ---------- new login ----------
// The site field holds host[:port]; keep http only when it's the tab's own http page.
const newUrl = () => {
  const site = $('nSite').value.trim();
  if (/^https?:\/\//.test(site)) return site;
  let tabHost = '';
  try { tabHost = /^http:/.test(siteUrl) ? new URL(siteUrl).host.replace(/^www\./, '') : ''; } catch {}
  return `${tabHost && tabHost === site.replace(/^www\./, '') ? 'http' : 'https'}://${site}`;
};
const sameSiteAsTab = () => !!tab && hostOf(newUrl()) === hostOf(siteUrl);
let custom = null; // saved options for the site, or null for Automatic
let pageRules = null;

$('goNew').onclick = async () => {
  showView('vNew');
  $('nSite').value = hostOf(siteUrl) || '';
  if (/^http:/.test(siteUrl) && new URL(siteUrl).port) $('nSite').value += `:${new URL(siteUrl).port}`;
  $('nUser').value = '';
  $('nFill').checked = !!tab && !!hostOf(siteUrl);
  $('newErr').textContent = '';
  await loadOptions();
  $('hmeBtn').hidden = (await chrome.storage.local.get('hmeEnabled').catch(() => ({}))).hmeEnabled === false;
  if (params.get('mode') === 'new' && standalone) toggleOptions(true);
  $('nUser').focus();
};

async function loadOptions() {
  custom = (await send({ type: 'pwOptions', url: newUrl() })).options || null;
  pageRules = sameSiteAsTab() ? (await chrome.tabs.sendMessage(tab.id, { type: 'pageRules' }, { frameId: 0 }).catch(() => null))?.rules || null : null;
  renderOptions();
  await regen();
}

function renderOptions() {
  const o = custom || { length: 20, lower: true, upper: true, digit: true, special: true, specialChars: "-~!@#$%^&*_+=`|(){}[:;\"'<>,.?]/" };
  for (const b of document.querySelectorAll('.seg button')) b.classList.toggle('on', b.dataset.style === (custom ? 'custom' : 'auto'));
  $('customOpts').hidden = !custom;
  $('autoHelp').hidden = !!custom;
  $('oLen').value = o.length;
  $('oLenV').textContent = o.length;
  $('oUpper').checked = o.upper; $('oLower').checked = o.lower; $('oDigit').checked = o.digit; $('oSpecial').checked = o.special;
  $('oSpecialChars').value = o.specialChars || '';
  $('oSpecialChars').disabled = !o.special;
  $('optSite').textContent = hostOf(newUrl()) || 'this site';
}

function readOptions() {
  return {
    length: +$('oLen').value, upper: $('oUpper').checked, lower: $('oLower').checked, digit: $('oDigit').checked,
    special: $('oSpecial').checked, specialChars: $('oSpecialChars').value,
  };
}

let saveOptT = 0;
async function optionsChanged() {
  custom = readOptions();
  renderOptions();
  await regen();
  clearTimeout(saveOptT);
  saveOptT = setTimeout(() => send({ type: 'setPwOptions', url: newUrl(), options: custom }), 300);
}

function toggleOptions(force) {
  const open = force ?? $('pwOpts').hidden;
  $('pwOpts').hidden = !open;
  $('optBtn').classList.toggle('on', open);
}
$('optBtn').onclick = () => toggleOptions();
for (const b of document.querySelectorAll('.seg button')) {
  b.onclick = async () => {
    if (b.dataset.style === 'auto') {
      custom = null;
      await send({ type: 'setPwOptions', url: newUrl(), options: null });
      renderOptions();
      await regen();
    } else optionsChanged();
  };
}
for (const id of ['oLen', 'oUpper', 'oLower', 'oDigit', 'oSpecial', 'oSpecialChars']) $(id).addEventListener('input', optionsChanged);
$('nSite').addEventListener('change', loadOptions);

async function regen() {
  const r = await send({ type: 'generatePassword', url: newUrl(), page: pageRules, custom });
  $('nPass').value = r.password || '';
  $('pwNote').textContent = r.note || '';
}
$('regen').onclick = regen;

// A new Hide My Email address for the site, as the user name.
$('hmeBtn').onclick = async () => {
  $('hmeBtn').disabled = true;
  $('newErr').textContent = '';
  toast('Creating a Hide My Email address…');
  const r = await send({ type: 'createHme', url: newUrl() });
  $('hmeBtn').disabled = false;
  if (r.email) { $('nUser').value = r.email; return toast('Hide My Email address created'); }
  if (r.state === 'signedOut') {
    $('newErr').innerHTML = 'Hide My Email needs you signed in to iCloud. <a href="#" id="icl">Sign in…</a>';
    $('icl').onclick = (e) => { e.preventDefault(); send({ type: 'hmeSignIn', url: newUrl(), target: 'popup' }); if (!standalone) window.close(); };
  } else $('newErr').textContent = r.error || 'Couldn\'t create an address';
};

// Opens Passwords' own new-password sheet (it has Notes and the other fields) with the site filled in.
async function saveViaSheet() {
  const password = $('nPass').value;
  const r = await send({ type: 'newLogin', url: newUrl(), viaSheet: true });
  if (r.error) return ($('newErr').textContent = r.error);
  await navigator.clipboard.writeText(password).catch(() => {});
  $('newErr').textContent = '';
  toast('Passwords opened · password copied');
}
$('viaSheet').onclick = saveViaSheet;

$('newForm').onsubmit = async (e) => {
  e.preventDefault();
  const url = newUrl();
  const username = $('nUser').value.trim();
  const password = $('nPass').value;
  const r = await send({ type: 'newLogin', url, username, password, tabId: tab?.id });
  if (r.error) return ($('newErr').textContent = r.error);
  if (r.sheet) {
    // Local http page: Passwords can't save from here, so its sheet opened instead.
    await navigator.clipboard.writeText(password).catch(() => {});
    toast('Passwords opened · password copied');
  } else toast('Confirm in the Passwords prompt');
  if ($('nFill').checked && tab && sameSiteAsTab()) await chrome.tabs.sendMessage(tab.id, { type: 'fillNewLogin', username, password }, { frameId: 0 }).catch(() => null);
  if (standalone) return setTimeout(() => window.close(), 1600);
  showView('vMain');
  loadSite();
};

// ---------- add verification code ----------
let parsed = null;
let previewTimer = 0;

$('goOtp').onclick = () => openOtp(false);

function openOtp(screenMode) {
  showView('vOtp');
  resetOtp();
  if (screenMode) scanScreen();
}

function resetOtp() {
  parsed = null;
  $('otpDetails').hidden = true;
  $('otpErr').textContent = '';
  $('otpOk').textContent = '';
  $('otpPaste').value = '';
  clearInterval(previewTimer);
}

function otpError(msg) { $('otpErr').textContent = msg; $('otpOk').textContent = ''; }

function decodeImage(source, w, h) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  return window.jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' })?.data || null;
}

async function decodeFromBitmap(bmp) {
  // Try native size first, then a downscaled copy (jsQR is picky about very large or tiny modules).
  let text = decodeImage(bmp, bmp.width, bmp.height);
  if (!text && bmp.width > 1400) {
    const s = 1400 / bmp.width;
    text = decodeImage(bmp, Math.round(bmp.width * s), Math.round(bmp.height * s));
  }
  if (!text && 'BarcodeDetector' in window) {
    try { text = (await new BarcodeDetector({ formats: ['qr_code'] }).detect(bmp))[0]?.rawValue || null; } catch {}
  }
  return text;
}

$('scanBtn').onclick = async () => {
  $('otpErr').textContent = '';
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab?.windowId, { format: 'png' });
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const text = await decodeFromBitmap(bmp);
    if (!text) return otpErrorWithScreenOption('No QR code found in the visible part of this tab.');
    useOtpText(text);
  } catch (e) {
    otpErrorWithScreenOption(`Couldn't capture this tab (${e.message}).`);
  }
};

function otpErrorWithScreenOption(msg) {
  $('otpErr').innerHTML = `${esc(msg)} <a href="#" id="scrLink">Scan the whole screen instead</a>`;
  $('scrLink').onclick = async (e) => {
    e.preventDefault();
    // getDisplayMedia doesn't survive the toolbar popup closing, so do it in a small window.
    await chrome.windows.create({ url: chrome.runtime.getURL(`popup/popup.html?window=1&mode=otp&screen=1&tabUrl=${encodeURIComponent(siteUrl)}`), type: 'popup', width: 380, height: 560 });
    window.close();
  };
}

async function scanScreen() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor' }, audio: false });
    const track = stream.getVideoTracks()[0];
    const video = document.createElement('video');
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => setTimeout(r, 300));
    const bmp = await createImageBitmap(video);
    track.stop();
    const text = await decodeFromBitmap(bmp);
    if (!text) return otpError('No QR code found on screen. Make sure it is fully visible.');
    useOtpText(text);
  } catch (e) {
    otpError(e.name === 'NotAllowedError' ? 'Screen sharing was cancelled.' : `Screen capture failed: ${e.message}`);
  }
}

$('otpFile').onchange = async () => {
  const f = $('otpFile').files[0];
  if (!f) return;
  const text = await decodeFromBitmap(await createImageBitmap(f));
  $('otpFile').value = '';
  text ? useOtpText(text) : otpError('No QR code found in that image.');
};

$('otpPaste').addEventListener('input', () => {
  const v = $('otpPaste').value.trim();
  if (v.length >= 16) useOtpText(v, true);
});

document.addEventListener('paste', async (e) => {
  if ($('vOtp').hidden) return;
  const img = [...e.clipboardData.items].find((i) => i.type.startsWith('image/'));
  if (!img) return;
  e.preventDefault();
  const text = await decodeFromBitmap(await createImageBitmap(img.getAsFile()));
  text ? useOtpText(text) : otpError('No QR code found in the pasted image.');
});

function useOtpText(text, quiet = false) {
  try {
    parsed = parseOtp(text, { issuer: hostOf(siteUrl) });
  } catch (e) {
    if (!quiet) otpError(e.message);
    return;
  }
  $('otpErr').textContent = '';
  $('oAccount').value = parsed.account;
  $('oIssuer').value = parsed.issuer || hostOf(siteUrl);
  $('otpDetails').hidden = false;
  clearInterval(previewTimer);
  const upd = async () => {
    const { code, expiresAt } = await totp(parsed);
    $('oPreview').textContent = `${code.slice(0, Math.ceil(code.length / 2))} ${code.slice(Math.ceil(code.length / 2))}`;
    $('oPreviewSub').textContent = expiresAt ? `${Math.ceil((expiresAt - Date.now()) / 1000)}s` : '';
  };
  upd();
  previewTimer = setInterval(upd, 1000);
  $('otpSave').focus();
}

$('otpSave').onclick = async () => {
  if (!parsed) return;
  const p = { ...parsed, account: $('oAccount').value.trim(), issuer: $('oIssuer').value.trim() };
  $('otpSave').disabled = true;
  const r = await send({ type: 'addTotp', uri: buildOtpUri(p), url: siteUrl, issuer: p.issuer, account: p.account });
  $('otpSave').disabled = false;
  if (r.error) return otpError(r.error);
  $('otpOk').textContent = r.message || 'Added. Codes now appear on this site\'s code fields.';
  $('otpDetails').hidden = true;
  clearInterval(previewTimer);
  if (standalone) setTimeout(() => window.close(), 1500);
};

init();
