// Honey Crisp — content script.
// Shows a small suggestion panel under login / one-time-code fields, fills them,
// and offers to save a login after a form is submitted. All vault access goes
// through the background service worker; this file never talks to the native helper.
(() => {
  if (window.__pwxLoaded) return;
  window.__pwxLoaded = true;

  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
          else resolve(res || {});
        });
      } catch (e) {
        resolve({ error: String(e) }); // extension reloaded under us
      }
    });

  // Debug lines go to the background's log (field shapes and reasons only, never values).
  // Only while debugging is on (storage.local.debug), so normal use sends nothing extra.
  let debugOn = false;
  try { chrome.storage.local.get('debug', (r) => { debugOn = !!r?.debug; }); } catch {}
  const dbg = (...a) => { if (debugOn) send({ type: 'debug', line: `[${location.hostname}${window.top === window ? '' : ' iframe'}] ${a.join(' ')}` }); };
  const describe = (el) => {
    if (!(el instanceof Element)) return String(el);
    const a = (n) => el.getAttribute(n);
    return `<${el.tagName.toLowerCase()}${['type', 'name', 'id', 'autocomplete', 'inputmode', 'maxlength'].map((n) => (a(n) != null ? ` ${n}="${String(a(n)).slice(0, 30)}"` : '')).join('')}>`;
  };

  // ---------- field classification ----------
  const TEXTISH = new Set(['text', 'email', 'tel', 'number', '']);
  const OTP_RE = /(one[-_ ]?time|otp|2fa|two[-_ ]?factor|mfa|totp|verif|auth.?code|security.?code|passcode|token|pin\b|code)/i;
  const USER_RE = /(user|email|e-mail|login|account|identifier|handle|phone)/i;
  const NOT_USER_RE = /(search|query|coupon|promo|captcha|zip|postal|address|city|first|last|name_on)/i;

  // The site's own autocomplete value, even after we set autocomplete=off (see suppressBrowserSuggestions).
  const acOf = (el) => (el.dataset.pwxAc !== undefined ? el.dataset.pwxAc : el.getAttribute('autocomplete'));

  // The browser shows its own "previously typed" suggestions on top of our panel. autocomplete=off turns those
  // off for this one field (Chromium ignores it for addresses and passwords, but those are off already).
  let quietHere = true; // Settings: "Turn off the browser's suggestions" (everywhere, or not on this site)
  chrome.storage.local.get(['quietFields', 'quietExceptions']).then(({ quietFields = true, quietExceptions = [] }) => {
    const h = location.hostname.replace(/^www\./, '');
    quietHere = quietFields && !quietExceptions.some((x) => h === x || h.endsWith(`.${x}`));
  }).catch(() => {});
  function suppressBrowserSuggestions(el) {
    if (!quietHere || el.dataset.pwxAc !== undefined) return;
    el.dataset.pwxAc = el.getAttribute('autocomplete') ?? '';
    el.setAttribute('autocomplete', 'off');
  }

  const attrs = (el) =>
    [el.name, el.id, acOf(el), el.getAttribute('aria-label'), el.placeholder, el.className]
      .filter(Boolean)
      .join(' ');

  const visible = (el) => {
    if (!el.isConnected || el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
  };

  const scopeOf = (el) => el.form || el.closest('form, [role=form], [role=dialog], main, body') || document.body;

  const passwordFields = (scope) =>
    [...scope.querySelectorAll('input[type=password]')].filter(visible);

  function isOtp(el) {
    if (el.tagName !== 'INPUT' || !TEXTISH.has(el.type) && el.type !== 'password') return false;
    const ac = (acOf(el) || '').toLowerCase();
    if (ac === 'one-time-code') return true;
    if (el.type === 'password') return false;
    if (isSplitOtp(el)) return true;
    const a = attrs(el);
    if (!OTP_RE.test(a)) return false;
    if (USER_RE.test(a) && !/code/i.test(a)) return false;
    const ml = +el.maxLength;
    return ml <= 0 || (ml >= 4 && ml <= 10);
  }

  // Six (or so) one-character boxes in a row.
  function splitGroup(el) {
    if (+el.maxLength !== 1) return null;
    const parent = el.closest('form, fieldset, div');
    if (!parent) return null;
    let p = el.parentElement;
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
      const boxes = [...p.querySelectorAll('input')].filter((i) => +i.maxLength === 1 && visible(i));
      if (boxes.length >= 4 && boxes.length <= 8) return boxes;
    }
    return null;
  }
  const isSplitOtp = (el) => !!splitGroup(el);

  function isNewPassword(el) {
    if (el.type !== 'password') return false;
    const ac = (acOf(el) || '').toLowerCase();
    if (ac === 'new-password') return true;
    if (ac === 'current-password') return false;
    const pw = passwordFields(scopeOf(el));
    if (pw.length >= 2) return true; // password + confirm, or change-password
    return /(new|create|confirm|register|signup|sign-up|choose)/i.test(attrs(el));
  }

  function isUsername(el) {
    if (el.tagName !== 'INPUT' || !TEXTISH.has(el.type)) return false;
    const ac = (acOf(el) || '').toLowerCase().split(/\s+/);
    if (ac.includes('username') || ac.includes('email') || ac.includes('webauthn')) return true;
    if (isOtp(el)) return false;
    const a = attrs(el);
    if (NOT_USER_RE.test(a)) return false;
    const scope = scopeOf(el);
    const pw = passwordFields(scope);
    if (pw.length) {
      // the text field right before the first password field
      const fields = [...scope.querySelectorAll('input')].filter(visible);
      const idx = fields.indexOf(pw[0]);
      const before = fields.slice(0, idx).filter((f) => TEXTISH.has(f.type));
      return before[before.length - 1] === el || (USER_RE.test(a) && before.includes(el));
    }
    // identifier-first sign in (no password field yet)
    return el.type === 'email' || USER_RE.test(a);
  }

  // An email box: type=email, autocomplete=email, or named like one.
  function isEmailField(el) {
    if (el.tagName !== 'INPUT' || !TEXTISH.has(el.type)) return false;
    if (el.type === 'email') return true;
    const ac = (acOf(el) || '').toLowerCase().split(/\s+/);
    if (ac.includes('email')) return true;
    if (isOtp(el)) return false;
    return /e-?mail/i.test(attrs(el)) && !NOT_USER_RE.test(attrs(el));
  }
  // Sign-up or other "give us an email" forms, as opposed to signing in.
  const isSignupScope = (el) => passwordFields(scopeOf(el)).some(isNewPassword);

  function usernameFor(pwEl) {
    const scope = scopeOf(pwEl);
    const fields = [...scope.querySelectorAll('input')].filter(visible);
    const idx = fields.indexOf(pwEl);
    for (let i = idx - 1; i >= 0; i--) {
      if (TEXTISH.has(fields[i].type) && !isOtp(fields[i])) return fields[i];
    }
    return null;
  }

  // ---------- filling ----------
  // Fields we filled, with the value we put in. Focus moving onto one of these (our own focus()
  // after a fill, or the site jumping to the next box) shouldn't offer to fill it again.
  const filledByUs = new WeakMap();

  let fillingUntil = 0; // focus events caused by our own fill (el.focus() below) fire before the value is set

  function setValue(el, value) {
    fillingUntil = Date.now() + 400;
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus({ preventScroll: true });
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    filledByUs.set(el, value);
    el.classList.add('pwx-filled');
    setTimeout(() => el.classList.remove('pwx-filled'), 900);
  }

  function fillLogin(anchor, username, password) {
    let userEl = null, pwEl = null;
    if (anchor.type === 'password') {
      pwEl = anchor;
      userEl = usernameFor(anchor);
    } else {
      userEl = anchor;
      pwEl = passwordFields(scopeOf(anchor))[0] || null;
    }
    if (userEl && username && userEl.value !== username) setValue(userEl, username);
    if (pwEl && password) setValue(pwEl, password);
    (pwEl || userEl)?.focus({ preventScroll: true });
  }

  function fillNewPassword(anchor, password) {
    for (const f of passwordFields(scopeOf(anchor))) {
      if (acOf(f) === 'current-password') continue;
      setValue(f, password);
    }
  }

  // What the page says about acceptable passwords, for the generator (lib/pwgen.js).
  function pageRules(el) {
    const scope = scopeOf(el);
    const pws = passwordFields(scope);
    const withRules = [el, ...pws].find((f) => f.getAttribute('passwordrules'));
    const num = (n) => (n > 0 ? n : 0);
    return {
      passwordrules: withRules?.getAttribute('passwordrules') || '',
      minLength: Math.max(0, ...pws.concat(el).map((f) => num(f.minLength))),
      maxLength: Math.min(...pws.concat(el).map((f) => num(f.maxLength)).filter(Boolean), 0x7fffffff) % 0x7fffffff,
      pattern: [el, ...pws].find((f) => f.getAttribute('pattern'))?.getAttribute('pattern') || '',
    };
  }

  function newPasswordTarget() {
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && (a.type === 'password' || isUsername(a))) return a;
    return passwordFields(document).find(isNewPassword) || passwordFields(document)[0] || null;
  }

  function fillCode(el, code) {
    const group = splitGroup(el);
    if (group) group.forEach((box, i) => setValue(box, code[i] || ''));
    else setValue(el, code);
  }

  // ---------- panel (shadow DOM, positioned under the field) ----------
  const host = document.createElement('pwx-panel');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;display:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
  <style>
    :host { all: initial; }
    .p { font: 13px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
         color: #1d1d1f; background: rgba(255,255,255,.92); backdrop-filter: blur(20px) saturate(1.6);
         -webkit-backdrop-filter: blur(20px) saturate(1.6);
         border: .5px solid rgba(0,0,0,.12); border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.16), 0 1px 3px rgba(0,0,0,.08);
         min-width: 240px; max-width: 360px; padding: 5px; overflow: hidden;
         animation: in .12s ease-out; }
    @keyframes in { from { opacity: 0; transform: translateY(-4px) } }
    @media (prefers-color-scheme: dark) {
      .p { color: #f5f5f7; background: rgba(40,40,44,.9); border-color: rgba(255,255,255,.12); }
      .row:hover, .row.sel { background: rgba(255,255,255,.08) !important; }
      .sub, .hdr, .msg { color: #a1a1a6 !important; }
      button.lnk { color: #3b8cff; }
      .row.sel { box-shadow: inset 0 0 0 1px rgba(59,140,255,.5); }
    }
    .hdr { display:flex; align-items:center; gap:6px; padding: 4px 8px 6px; font-size: 11px; color: #6e6e73; font-weight: 500; }
    .hdr svg { width: 12px; height: 12px; }
    .hdr .x { margin-left:auto; cursor:pointer; border:0; background:none; color:inherit; font-size:15px; line-height:1; width:18px; height:18px; border-radius:50%; padding:0; }
    .hdr .x:hover { background: rgba(127,127,127,.18); }
    .row { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: 8px; cursor: default; }
    .row:hover, .row.sel { background: rgba(0,0,0,.055); }
    .row.sel { box-shadow: inset 0 0 0 1px rgba(10,102,232,.35); }
    .row { transition: background .08s; }
    .ic { width: 26px; height: 26px; border-radius: 7px; flex: none; display:grid; place-items:center;
          background: linear-gradient(#5a8dfa,#2f6ae6); color: white; font-weight: 600; font-size: 12px; }
    .ic.code { background: linear-gradient(#45c46a,#2aa04e); }
    .ic.gen { background: linear-gradient(#ffb340,#ff8f00); }
    .ic.key { background: linear-gradient(#8e8e93,#636366); }
    .ic.hme { background: linear-gradient(#5ac8fa,#0a84ff); }
    .ic svg { width: 15px; height: 15px; }
    .t { min-width: 0; flex: 1; }
    .main { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mono { font: 600 15px/1.2 ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: .06em; }
    .sub { font-size: 11.5px; color: #6e6e73; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ring { width: 18px; height: 18px; flex: none; }
    .msg { padding: 8px; color: #6e6e73; }
    button.lnk { all: unset; color: #0a66e8; cursor: pointer; font-weight: 500; }
  </style>
  <div class="p" part="panel"><div class="hdr"><svg viewBox="0 0 16 16"><path fill="currentColor" fill-rule="evenodd" d="M10.5 1a4.5 4.5 0 0 0-4.3 5.8L1 12v3h3v-1.5h1.5V12H7l1.2-1.2A4.5 4.5 0 1 0 10.5 1zm1 2.2a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6z"/></svg><span class="ht">Passwords</span><button class="x" title="Dismiss (Esc)">×</button></div><div class="list"></div></div>`;
  const listEl = root.querySelector('.list');
  const titleEl = root.querySelector('.ht');
  // On click, not mousedown: closing mid-press would let the release land on the page underneath.
  root.querySelector('.x').addEventListener('mousedown', (e) => e.preventDefault());
  root.querySelector('.x').addEventListener('click', () => hide(true));
  window.__pwxShield?.set(host, root); // see "click shield" in early.js

  let anchor = null;          // input the panel is attached to
  let items = [];             // [{el, run}]
  let selIdx = -1;
  let rafId = 0;
  let expiryTimer = 0;
  const dismissedFor = new WeakSet(); // fields the user closed the panel on; don't reopen until refocus

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // The dialog or popover the field is in. Everything outside a modal dialog is inert (clicks fall
  // through it), so our panel has to live inside.
  function dialogOf(el) {
    for (let n = el; n; n = n.assignedSlot || n.parentNode || n.host) {
      if (n instanceof Element && n.matches('dialog, [popover], [role=dialog], [role=alertdialog], [aria-modal=true]')) return n;
    }
    return null;
  }

  // A manual popover is drawn in the browser's top layer: above any dialog, and not clipped or
  // shifted by the styles of the element it's in.
  function mountIn(h, container) {
    const parent = container || document.body || document.documentElement;
    if (h.parentNode !== parent) parent.appendChild(h);
    if (h.hasAttribute('inert')) h.removeAttribute('inert'); // some dialog libraries set it on everything else
    try {
      h.popover = 'manual';
      if (!h.matches(':popover-open')) h.showPopover();
    } catch { /* still shown, as a fixed box */ }
  }

  function position() {
    if (!anchor) return;
    // The single biggest source of "the box stuck around": the field went away or scrolled off.
    if (!anchor.isConnected || !visible(anchor) || document.visibilityState !== 'visible') return hide(false, `position: connected=${anchor.isConnected} visible=${visible(anchor)} vis=${document.visibilityState}`);
    if (!host.isConnected || host.hasAttribute('inert')) mountIn(host, dialogOf(anchor)); // the page re-rendered around us
    const r = anchor.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return hide(false, 'position: offscreen');
    const ph = host.offsetHeight || 0;
    const below = r.bottom + 6;
    const top = below + ph > innerHeight && r.top - ph - 6 > 0 ? r.top - ph - 6 : below;
    host.style.transform = `translate(${Math.max(6, Math.min(r.left, innerWidth - host.offsetWidth - 6))}px, ${top}px)`;
    host.style.minWidth = `${Math.min(Math.max(r.width, 240), 360)}px`;
    rafId = requestAnimationFrame(position);
  }

  function show(el, title, rows) {
    if (!rows.length) return hide();
    anchor = el;
    titleEl.textContent = title;
    listEl.replaceChildren();
    items = rows.map((row) => {
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = row.html;
      div.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }); // keep focus in the field
      div.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); choose(row); });
      listEl.appendChild(div);
      return { el: div, row };
    });
    selIdx = -1;
    mountIn(host, dialogOf(el));
    host.style.display = 'block';
    cancelAnimationFrame(rafId);
    position();
  }

  function hide(userDismissed = false, reason = '') {
    if (anchor && reason) dbg('hide:', reason);
    if (userDismissed && anchor) dismissedFor.add(anchor);
    cancelAnimationFrame(rafId);
    clearTimeout(expiryTimer);
    host.style.display = 'none';
    try { host.hidePopover(); } catch { /* wasn't open */ }
    listEl.replaceChildren();
    items = [];
    anchor = null;
  }

  async function choose(row) {
    const el = anchor;
    hide();
    if (el) await row.run(el);
  }

  function select(delta) {
    if (!items.length) return;
    items[selIdx]?.el.classList.remove('sel');
    selIdx = (selIdx + delta + items.length) % items.length;
    items[selIdx].el.classList.add('sel');
    items[selIdx].el.scrollIntoView({ block: 'nearest' });
  }

  const initial = (s) => esc((s || '?').trim()[0]?.toUpperCase() || '?');
  const site = location.hostname.replace(/^www\./, '');

  function ring(fraction) {
    const c = 2 * Math.PI * 7;
    return `<svg class="ring" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7" fill="none" stroke="rgba(127,127,127,.25)" stroke-width="2"/><circle cx="9" cy="9" r="7" fill="none" stroke="#2aa04e" stroke-width="2" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - fraction)}" transform="rotate(-90 9 9)"/></svg>`;
  }

  // ---------- what to show for a focused field ----------
  let focusSeq = 0;
  async function onFieldFocus(el, explicit = false) {
    if (dismissedFor.has(el)) return;
    if (!explicit && (Date.now() < fillingUntil || (el.value && filledByUs.get(el) === el.value))) return dbg('skip: just filled', describe(el));
    const seq = ++focusSeq;
    const kind = isOtp(el) ? 'otp' : isNewPassword(el) ? 'new'
      : isEmailField(el) && (isSignupScope(el) || !passwordFields(scopeOf(el)).length && !isUsername(el)) ? 'email'
      : el.type === 'password' || isUsername(el) ? 'login'
      : isEmailField(el) ? 'email' : null;
    if (!kind) return;
    suppressBrowserSuggestions(el);

    if (kind === 'otp') {
      if (el.value.length >= 4) return;
      const res = await send({ type: 'codes', url: location.href });
      dbg('otp field', describe(el), `codes=${res.codes?.length ?? 'err:' + (res.error || res.state)}`, `stillFocused=${document.activeElement === el}`, `active=${describe(document.activeElement)}`, `seqOk=${seq === focusSeq}`, `split=${!!splitGroup(el)}`);
      if (seq !== focusSeq || document.activeElement !== el) return;
      return showCodes(el, res.codes || [], res);
    }

    if (kind === 'new') {
      const res = await send({ type: 'generatePassword', url: location.href, page: pageRules(el) });
      if (seq !== focusSeq || document.activeElement !== el || !res.password) return;
      const local = location.protocol === 'http:';
      const sub = res.note || (local ? 'You can save it in Passwords after you submit' : 'Passwords asks to save it when you submit');
      return show(el, 'Strong password', [{
        html: `<div class="ic gen">✦</div><div class="t"><div class="main mono" style="font-size:13px">${esc(res.password)}</div><div class="sub">${esc(sub)}</div></div>`,
        run: (a) => { fillNewPassword(a, res.password); pendingGenerated = res.password; },
      }, {
        html: `<div class="ic key">⚙︎</div><div class="t"><div class="main">Password options…</div><div class="sub">Length and characters for ${esc(site)}</div></div>`,
        run: () => send({ type: 'openPopup', mode: 'new' }),
      }]);
    }

    if (kind === 'email') return showEmails(el, seq);

    const res = await send({ type: 'logins', url: location.href });
    if (seq !== focusSeq || document.activeElement !== el) return;
    const passkeyRows = passkey.active && el.type !== 'password' ? [{
      html: `<div class="ic key">${KEY_SVG}</div><div class="t"><div class="main">Sign in with a passkey</div><div class="sub">${esc(passkey.rpId.replace(/^www\./, ''))} · Touch ID</div></div>`,
      run: () => document.dispatchEvent(new CustomEvent('pwx:passkey-use')),
    }] : [];
    if (res.state && res.state !== 'ready') {
      if (passkeyRows.length) return show(el, 'Passkeys', passkeyRows);
      return showNotReady(el, res);
    }
    const typed = el.type !== 'password' ? el.value.trim().toLowerCase() : '';
    const logins = (res.logins || []).filter((l) => !typed || l.username.toLowerCase().includes(typed));
    const emailBox = el.type !== 'password' && isEmailField(el);
    if (emailBox && !logins.length && !passkeyRows.length) return showEmails(el, seq);
    const moreRows = emailBox ? [{
      html: `<div class="ic hme">${MAIL_SVG}</div><div class="t"><div class="main">Hide My Email or another email…</div></div>`,
      run: (a) => { a.focus({ preventScroll: true }); showEmails(a, focusSeq); },
    }] : [];
    show(el, `Passwords for ${site}`, passkeyRows.concat(logins.slice(0, 8).map((l) => ({
      html: `<div class="ic">${initial(l.username)}</div><div class="t"><div class="main">${esc(l.username || '(no user name)')}</div><div class="sub">${esc(l.site || site)}</div></div>`,
      run: async (a) => {
        const r = await send({ type: 'password', url: location.href, username: l.username });
        if (r.password != null) fillLogin(a, r.username ?? l.username, r.password);
      },
    }))).concat(moreRows));
  }

  // ---------- email fields: Hide My Email and the user's own addresses ----------
  const MAIL_SVG = '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M2 3.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zm.4 1.3L8 8.6l5.6-3.8H2.4zM2.2 6v5.2h11.6V6L8 9.9 2.2 6z"/></svg>';

  let hmeTarget = null; // the email box waiting for an address while the user signs in to iCloud

  async function showEmails(el, seq) {
    const res = await send({ type: 'emailSuggestions', url: location.href });
    if (seq !== focusSeq || document.activeElement !== el) return;
    const typed = el.value.trim().toLowerCase();
    const match = (e) => !typed || e.toLowerCase().includes(typed);
    const hme = res.hme || {};
    const rows = [];
    for (const e of (hme.existing || []).filter((x) => match(x.email))) {
      rows.push({
        html: `<div class="ic hme">${MAIL_SVG}</div><div class="t"><div class="main">${esc(e.email)}</div><div class="sub">Hide My Email · used for ${esc(e.label || site)}</div></div>`,
        run: (a) => setValue(a, e.email),
      });
    }
    if (!(hme.existing || []).length && (!typed || hme.candidate?.includes(typed))) {
      if (hme.state === 'ready') {
        rows.push({
          html: `<div class="ic hme">${MAIL_SVG}</div><div class="t"><div class="main">${hme.candidate ? esc(hme.candidate) : 'Hide My Email'}</div><div class="sub">New Hide My Email address for ${esc(site)} · forwards to you</div></div>`,
          run: async (a) => {
            const r = await send({ type: 'createHme', url: location.href, hme: hme.candidate || '' });
            if (r.email) { setValue(a, r.email); a.focus({ preventScroll: true }); }
            else show(a, 'Hide My Email', [{ html: `<div class="msg">${esc(r.error || 'Couldn\'t create an address')}</div>`, run: () => {} }]);
          },
        });
      } else if (hme.state === 'signedOut') {
        rows.push({
          html: `<div class="ic hme">${MAIL_SVG}</div><div class="t"><div class="main">Hide My Email</div><div class="sub">Sign in to iCloud to create one</div></div>`,
          run: (a) => { hmeTarget = a; send({ type: 'hmeSignIn', url: location.href }); },
        });
      } else if (hme.error) {
        rows.push({ html: `<div class="ic hme">${MAIL_SVG}</div><div class="t"><div class="main">Hide My Email</div><div class="sub">${esc(hme.error)}</div></div>`, run: () => {} });
      }
    }
    for (const e of (res.emails || []).filter(match)) {
      if (e === typed) continue;
      rows.push({
        html: `<div class="ic">${initial(e)}</div><div class="t"><div class="main">${esc(e)}</div><div class="sub">Your email</div></div>`,
        run: (a) => setValue(a, e),
      });
    }
    if (!rows.length) return hide();
    show(el, 'Email', rows.slice(0, 8));
  }

  function showNotReady(el, res) {
    const text = res.state === 'needsPairing'
      ? 'Click to connect to Passwords'
      : res.state === 'locked' ? 'Passwords is locked — click to unlock' : (res.message || 'Passwords unavailable');
    show(el, 'Passwords', [{
      html: `<div class="ic">!</div><div class="t"><div class="main">${esc(text)}</div><div class="sub">Opens the extension</div></div>`,
      run: () => send({ type: 'openPopup' }),
    }]);
  }

  function showCodes(el, codes, res) {
    if (res.state && res.state !== 'ready') return showNotReady(el, res);
    const now = Date.now();
    codes = codes.filter((c) => !c.expiresAt || c.expiresAt > now + 1500);
    if (!codes.length) return hide(false, 'no unexpired codes');
    show(el, 'Verification codes', codes.slice(0, 6).map((c) => {
      const left = c.expiresAt ? (c.expiresAt - now) / ((c.period || 30) * 1000) : 1;
      return {
        html: `<div class="ic code">#</div><div class="t"><div class="main mono">${c.code ? esc(c.code) : 'Fill code'}</div><div class="sub">${esc(c.label || (c.source === 'sms' ? 'From Messages' : c.username || site))}</div></div>${c.expiresAt && c.code ? ring(Math.max(0, Math.min(1, left))) : ''}`,
        run: async (a) => {
          if (c.code) { fillCode(a, c.code); send({ type: 'didFillCode', code: c, url: location.href }); return; }
          const r = await send({ type: 'didFillCode', code: c, url: location.href });
          if (r.code) fillCode(a, r.code);
          else dbg('code fetch failed', r.error || 'empty');
        },
      };
    }));
    // Refresh exactly when the soonest code rolls over, instead of leaving stale ones up.
    const nextExpiry = Math.min(...codes.map((c) => c.expiresAt || Infinity));
    clearTimeout(expiryTimer);
    if (Number.isFinite(nextExpiry)) {
      expiryTimer = setTimeout(() => { if (anchor === el && document.activeElement === el) onFieldFocus(el); else hide(); }, Math.max(500, nextExpiry - Date.now()));
    }
  }

  // ---------- event wiring ----------
  const fieldFromEvent = (e) => {
    const t = e.composedPath?.()[0] || e.target;
    return t instanceof HTMLInputElement ? t : null;
  };

  document.addEventListener('focusin', (e) => {
    const el = fieldFromEvent(e);
    if (!el) return hide(false, 'focus moved to non-input');
    if (el !== anchor) dismissedFor.delete(el);
    onFieldFocus(el);
  }, true);

  document.addEventListener('focusout', (e) => {
    // Clicking a row uses mousedown.preventDefault, so focus never leaves the field for that.
    setTimeout(() => {
      const a = document.activeElement;
      if (anchor && a !== anchor && !(a instanceof HTMLInputElement && splitGroup(anchor)?.includes(a))) hide(false, `focusout: active=${describe(a)}`);
    }, 0);
  }, true);

  document.addEventListener('input', (e) => {
    const el = fieldFromEvent(e);
    if (!el || el !== anchor) return;
    if (isOtp(el) && (el.value.length >= 4 || splitGroup(el))) return hide(false, `input event len=${el.value.length}`); // user is typing the code themselves
    if (el.type !== 'password' && !isOtp(el)) onFieldFocus(el); // filter logins by what's typed
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!anchor || e.target !== anchor) return;
    if (e.key === 'Escape') { e.stopPropagation(); hide(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); select(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(-1); }
    else if (e.key === 'Enter' && selIdx >= 0) { e.preventDefault(); e.stopPropagation(); choose(items[selIdx].row); }
    else if (e.key === 'Tab') hide();
  }, true);

  // Click anywhere else closes it (covers pages that swallow focus events).
  document.addEventListener('pointerdown', (e) => {
    if (anchor && e.target !== anchor && !e.composedPath().includes(host)) hide(false, `pointerdown on ${describe(e.target)}`);
  }, true);
  document.addEventListener('visibilitychange', () => document.visibilityState !== 'visible' && hide(false, 'tab hidden'));
  addEventListener('blur', () => hide(false, 'window blur'));
  addEventListener('pagehide', () => hide());

  // Clicking a focused field whose panel is closed (after Esc, a pick, or a cancelled passkey) reopens it.
  document.addEventListener('click', (e) => {
    const el = fieldFromEvent(e);
    if (el && el === document.activeElement && !anchor) {
      dismissedFor.delete(el);
      onFieldFocus(el, true);
    }
  }, true);

  // ---------- passkeys (see passkey-main.js, which runs in the page world) ----------
  const KEY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="4.5"/><path d="M11.2 11.2 20 20M16.5 16.5l2.5-2.5M14 14l2-2"/></svg>';
  const passkey = { active: false, rpId: site };
  document.addEventListener('pwx:passkey-state', (e) => {
    try { Object.assign(passkey, JSON.parse(e.detail)); } catch { return; }
    // Refresh an open login panel so the passkey row appears or goes away.
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && a.type !== 'password' && isUsername(a) && !dismissedFor.has(a)) onFieldFocus(a);
  });
  document.dispatchEvent(new CustomEvent('pwx:passkey-query'));

  // Fields that are already focused when we load (autofocus).
  if (document.activeElement instanceof HTMLInputElement) onFieldFocus(document.activeElement);

  // ---------- capture submitted logins for "save password?" ----------
  let pendingGenerated = null;
  let lastCapture = 0;

  function captureFrom(scope) {
    const pws = passwordFields(scope).filter((p) => p.value);
    if (!pws.length) return;
    const now = Date.now();
    if (now - lastCapture < 800) return;
    lastCapture = now;
    const isNew = pws.some(isNewPassword);
    const newPw = pws.filter((p) => acOf(p) !== 'current-password');
    const password = (isNew ? newPw[newPw.length - 1] : pws[0]).value;
    const userEl = usernameFor(pws[0]);
    const username = userEl?.value?.trim() || document.querySelector('input[autocomplete=username]')?.value?.trim() || sessionUser || '';
    send({ type: 'capture', url: location.href, username, password, isNew, generated: password === pendingGenerated })
      .then((r) => { if (r?.offer) showSaveOffer(username); });
  }

  // ---------- "Save in Passwords…" card for local http pages ----------
  // Passwords stores nothing from its save dialog on local http pages, so the background holds the
  // login for a minute and we offer to open Passwords' own new-password sheet instead.
  let offerHost = null;
  function showSaveOffer(username) {
    if (window.top !== window) return;
    window.__pwxShield?.delete(offerHost);
    offerHost?.remove();
    offerHost = document.createElement('pwx-save');
    offerHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:12px;right:12px;';
    const r = offerHost.attachShadow({ mode: 'closed' });
    r.innerHTML = `<style>${root.querySelector('style').textContent}
      .p { width: 300px; padding: 10px 12px 12px; }
      .body { font-size: 12px; color: #6e6e73; margin: 2px 0 10px; line-height: 1.4; }
      .btns { display: flex; gap: 8px; justify-content: flex-end; }
      .btns button { font: 500 12.5px -apple-system, system-ui, sans-serif; border-radius: 7px; padding: 5px 11px; border: .5px solid rgba(0,0,0,.15); background: rgba(127,127,127,.12); color: inherit; cursor: pointer; }
      .btns button.primary { background: #0a66e8; border-color: #0a66e8; color: white; }
      @media (prefers-color-scheme: dark) { .body { color: #a1a1a6; } }
    </style>
    <div class="p"><div class="row" style="padding:0 0 4px"><div class="ic gen">✦</div><div class="t"><div class="main">Save this password?</div><div class="sub">${esc(username || 'No user name')} · ${esc(location.host)}</div></div></div>
      <div class="body">Passwords can't save from local pages here. Open Passwords with this site filled in, and paste the password, which is copied for you.</div>
      <div class="btns"><button class="no">Not now</button><button class="primary yes">Save in Passwords…</button></div></div>`;
    window.__pwxShield?.set(offerHost, r);
    const close = () => { window.__pwxShield?.delete(offerHost); offerHost?.remove(); offerHost = null; };
    r.querySelector('.no').onclick = () => { send({ type: 'dropOffer' }); close(); };
    r.querySelector('.yes').onclick = async () => {
      const res = await send({ type: 'saveViaSheet', url: location.href });
      if (res.error) { r.querySelector('.body').textContent = res.error; return; }
      const copied = await copyText(res.password, r);
      r.querySelector('.body').textContent = copied ? 'Password copied. Paste it into the Password field in Passwords.' : 'Passwords is open. Couldn\'t copy the password; use ＋ New password in the toolbar instead.';
      r.querySelector('.btns').innerHTML = '<button class="no">Done</button>';
      r.querySelector('.no').onclick = close;
      setTimeout(close, 8000);
    };
    mountIn(offerHost, [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal')).pop());
  }

  async function copyText(text, shadow) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    // Not a secure context (e.g. a LAN address): the old way still works inside a click.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;';
    shadow.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }

  // After a local form submit the page usually navigates; the new page picks the offer up.
  if (location.protocol === 'http:' && window.top === window) {
    send({ type: 'takeOffer', url: location.href }).then((r) => { if (r?.offer) showSaveOffer(r.username); });
  }

  // Identifier-first flows: remember the user name from step 1 for step 2.
  let sessionUser = '';
  document.addEventListener('change', (e) => {
    const el = fieldFromEvent(e);
    if (el && isUsername(el) && el.value.trim()) sessionUser = el.value.trim();
  }, true);

  // Emails the user typed into a form they submitted become suggestions for other email boxes.
  function rememberEmailsFrom(scope) {
    const emails = [...scope.querySelectorAll('input')].filter((i) => visible(i) && isEmailField(i) && filledByUs.get(i) !== i.value).map((i) => i.value.trim()).filter((v) => v.includes('@'));
    if (emails.length) send({ type: 'rememberEmails', emails });
  }

  document.addEventListener('submit', (e) => { captureFrom(e.target); rememberEmailsFrom(e.target); }, true);
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button, input[type=submit], [role=button]');
    if (!b) return;
    if (b.type === 'submit' || /(sign|log)\s?in|continue|next|submit|create|register|save|update/i.test(b.textContent || b.value || '')) {
      captureFrom(scopeOf(b));
      if (b.type !== 'submit') rememberEmailsFrom(scopeOf(b)); // real submits are handled by the submit listener
    }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'password') captureFrom(scopeOf(e.target));
  }, true);

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'fillLogin') {
      const target = (document.activeElement instanceof HTMLInputElement && (isUsername(document.activeElement) || document.activeElement.type === 'password'))
        ? document.activeElement
        : passwordFields(document)[0] || [...document.querySelectorAll('input')].find((i) => visible(i) && isUsername(i));
      if (target) fillLogin(target, msg.username, msg.password);
      reply({ ok: !!target });
    } else if (msg.type === 'fillCode') {
      const target = document.activeElement instanceof HTMLInputElement && isOtp(document.activeElement)
        ? document.activeElement
        : [...document.querySelectorAll('input')].find((i) => visible(i) && isOtp(i));
      if (target) fillCode(target, msg.code);
      reply({ ok: !!target });
    } else if (msg.type === 'fillNewLogin') {
      const target = newPasswordTarget();
      if (target) {
        const pw = target.type === 'password' ? target : passwordFields(scopeOf(target))[0];
        const userEl = target.type === 'password' ? usernameFor(target) : target;
        if (userEl && msg.username) setValue(userEl, msg.username);
        if (pw) { fillNewPassword(pw, msg.password); pendingGenerated = msg.password; }
      }
      reply({ ok: !!target });
    } else if (msg.type === 'pageRules') {
      if (window.top !== window) return; // let the top frame answer
      const target = newPasswordTarget();
      reply({ rules: target ? pageRules(target) : null });
    } else if (msg.type === 'hmeReady') {
      const el = hmeTarget && hmeTarget.isConnected ? hmeTarget : null;
      hmeTarget = null;
      if (el && msg.email) { el.focus({ preventScroll: true }); setValue(el, msg.email); }
      else if (el && msg.error) show(el, 'Hide My Email', [{ html: `<div class="msg">${esc(msg.error)}</div>`, run: () => {} }]);
      reply({ ok: !!el });
    } else if (msg.type === 'hidePanel') hide();
    else if (msg.type === 'codesAvailable') {
      const a = document.activeElement;
      if (a instanceof HTMLInputElement && isOtp(a)) { dismissedFor.delete(a); onFieldFocus(a); }
    }
  });


  // Subtle fill flash on the page's own fields.
  const st = document.createElement('style');
  st.textContent = 'input.pwx-filled{transition:background-color .9s ease-out;background-color:rgba(255,214,10,.35)!important}';
  (document.head || document.documentElement).appendChild(st);
})();
