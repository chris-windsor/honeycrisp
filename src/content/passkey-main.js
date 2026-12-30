// Runs in the page's own JavaScript world at document_start.
// Sites ask for passkey autofill with navigator.credentials.get({mediation: 'conditional'}),
// which makes the browser draw its own passkey menu over the page. We hold that request instead,
// tell our panel a passkey is available, and when the user picks it we run a normal
// (modal) passkey request and hand its result back to the site's original promise.
(() => {
  const creds = navigator.credentials;
  if (!creds || !creds.get || creds.__pwxWrapped) return;
  const origGet = creds.get.bind(creds);
  let held = null; // { options, resolve, reject, cleanup }

  const notify = (active, rpId) =>
    document.dispatchEvent(new CustomEvent('pwx:passkey-state', { detail: JSON.stringify({ active, rpId: rpId || location.hostname }) }));

  function release() {
    if (!held) return;
    held.cleanup();
    held = null;
    notify(false);
  }

  creds.get = function get(options) {
    if (!options || options.mediation !== 'conditional' || !options.publicKey) return origGet(options);
    // A new conditional request replaces an older one (sites re-issue them after aborting).
    if (held) { const old = held; release(); old.reject(new DOMException('Replaced by a newer request', 'AbortError')); }
    return new Promise((resolve, reject) => {
      const signal = options.signal;
      const onAbort = () => {
        if (held?.resolve !== resolve) return;
        release();
        reject(signal.reason instanceof DOMException ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      held = { options, resolve, reject, cleanup: () => signal?.removeEventListener('abort', onAbort) };
      notify(true, options.publicKey.rpId);
    });
  };
  Object.defineProperty(creds, '__pwxWrapped', { value: true });

  // Our panel asks for the passkey. This runs inside the click, so the page still has user activation.
  document.addEventListener('pwx:passkey-use', () => {
    if (!held) return;
    const h = held;
    const { mediation, signal, ...rest } = h.options;
    origGet({ ...rest, ...(signal ? { signal } : {}) }).then(
      (cred) => { if (held === h) { release(); h.resolve(cred); } },
      (err) => {
        // User cancelled the macOS prompt: keep the request open so they can choose a password instead.
        if (err?.name === 'NotAllowedError') return;
        if (held === h) { release(); h.reject(err); }
      },
    );
  });

  // The isolated-world script may load after the request was made; let it ask.
  document.addEventListener('pwx:passkey-query', () => held && notify(true, held.options.publicKey.rpId));
})();
