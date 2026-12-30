// Runs at document_start, before the page's forms are parsed by the browser's autofill.
// Marks email, user name and one-time-code boxes autocomplete=off as they appear, so the browser's own
// suggestion menus (typed history, email aliases) don't open over ours. The site's original value
// is kept in data-pwx-ac, which content.js reads when classifying fields.
(() => {
  if (window.__pwxEarly) return;
  window.__pwxEarly = true;

  // ---------- click shield ----------
  // A press on our panel must never look like an "outside click" to the page, or sites close the
  // dialog holding the field. This listener is on window, in the capture phase, and registered before
  // any page script, so it runs first: it stops the page seeing the event, then hands a copy to our
  // own element. The copy isn't composed, so it can't leave our shadow root. Only real user input
  // counts; events a page makes up are ignored.
  const shields = new Map(); // host element -> its (closed) shadow root
  window.__pwxShield = shields; // this isolated world only; content.js registers the panel here
  let gesture = null; // the host the current press started on
  const onPointer = (e) => {
    if (!e.isTrusted) return;
    const path = e.composedPath();
    let host = null;
    for (const h of shields.keys()) if (path.includes(h)) host = h;
    if (e.type === 'pointerdown') gesture = host;
    // A press that began on us stays ours to the end, even if the panel closed or moved meanwhile.
    if (!host && !gesture) return;
    const inner = host && shields.get(host).elementFromPoint(e.clientX, e.clientY);
    if (e.type === 'click' && host && !inner) return; // keyboard or VoiceOver click: no point to look up
    e.stopImmediatePropagation();
    if (e.type === 'mousedown' || e.type === 'click') {
      e.preventDefault(); // mousedown: keep focus in the field
      const ours = host && (!gesture || gesture === host);
      if (e.type === 'click') gesture = null;
      if (ours && inner) inner.dispatchEvent(new MouseEvent(e.type, { bubbles: true, cancelable: true, composed: false, button: e.button, clientX: e.clientX, clientY: e.clientY }));
    }
  };
  for (const t of ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click', 'auxclick', 'dblclick', 'contextmenu']) {
    window.addEventListener(t, onPointer, { capture: true, passive: false });
  }

  const TEXTISH = new Set(['text', 'email', 'tel', '']);
  const NAME_RE = /(e-?mail|user|login|account|identifier|one[-_ ]?time|otp|2fa|verif)/i;
  const NOT_RE = /(search|query|coupon|promo|captcha|zip|postal|address|city)/i;

  function mark(el) {
    if (el.dataset.pwxAc !== undefined || !TEXTISH.has(el.type)) return;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const words = `${el.name} ${el.id} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`;
    const hit = el.type === 'email' || /\b(email|username|one-time-code|webauthn)\b/.test(ac) || (NAME_RE.test(words) && !NOT_RE.test(words));
    if (!hit) return;
    el.dataset.pwxAc = el.getAttribute('autocomplete') ?? '';
    el.setAttribute('autocomplete', 'off');
  }
  const scan = (root) => {
    if (root instanceof HTMLInputElement) return mark(root);
    root.querySelectorAll?.('input').forEach(mark);
  };
  const obs = new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
  });
  obs.observe(document, { childList: true, subtree: true });
  scan(document);

  // Settings: off everywhere, or off for this site. Storage answers after the page has started, so
  // start marking at once and put the site's own values back if it turns out to be off here.
  const host = location.hostname.replace(/^www\./, '');
  chrome.storage.local.get(['quietFields', 'quietExceptions']).then(({ quietFields = true, quietExceptions = [] }) => {
    if (quietFields && !quietExceptions.some((h) => host === h || host.endsWith(`.${h}`))) return;
    obs.disconnect();
    document.querySelectorAll('input[data-pwx-ac]').forEach((el) => {
      if (el.dataset.pwxAc) el.setAttribute('autocomplete', el.dataset.pwxAc); else el.removeAttribute('autocomplete');
      delete el.dataset.pwxAc;
    });
  }).catch(() => {});
})();
