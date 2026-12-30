# Development

There is no build step. To run the extension from a clone, click **Load unpacked** in `chrome://extensions`
and choose `src/`. It has the same ID as a released copy, so only one can be loaded at a time.

## Layout
- `src/background/`: native port, SRP pairing, AES-GCM session, message API
- `src/content/`: field detection, the suggestion panel, save capture and prompt
- `src/content/passkey-main.js`: runs in the page's own world, holds the site's passkey-autofill request
- `src/popup/`: the popup, also opened as a window for screen scanning
- `src/options/`: the settings page
- `src/lib/pwgen.js`: password generation and the `passwordrules` parser. `password-rules.json` is Apple's
  quirks list; refresh it from apple/password-manager-resources now and then.
- `src/lib/otp.js`: otpauth parsing and TOTP preview. `src/lib/jsQR.js` is vendored (Apache-2.0).
- `docs/PROTOCOL.md`: the helper protocol

## Test pages
Serve the repo root and open them.

- `test/popup.html`, `test/options.html`, `test/content-stub.html`: the popup, settings and the in-page
  panel and save card against stubbed APIs. Regenerate `test/popup.html` and `test/options.html` from
  `src/` after changing their markup (only the paths differ).
- `test/dialogs.html?kind=backdrop|closedby|popover|library`: fields in dialogs that close on outside
  clicks. Picking a login must fill it and leave the dialog open (use real clicks, not scripted ones).
- `test/harness.html`, `test/passkey.html`: the content script against stubbed data and a fake
  authenticator.

## Debugging
`scripts/debuglog.sh` prints the extension's log from Brave's profile, or Chrome's with
`scripts/debuglog.sh chrome`. It normally holds only errors and
session changes (disconnects, pairing).

For the full protocol trace, open the service worker console from `chrome://extensions` and run
`chrome.storage.local.set({ debug: true })`, then reload the pages you're testing. Set it back to `false`
when done. Neither log ever contains passwords, user names or codes.
