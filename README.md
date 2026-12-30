<p align="center"><img src="docs/icon.png" width="128" alt="Honey Crisp icon"></p>

<h1 align="center">Honey Crisp</h1>

<p align="center">A reworked iCloud Passwords extension for Chrome and Brave on macOS.</p>

<p align="center"><a href="../../releases/latest"><b>⬇︎ Download the latest release</b></a></p>

---

Fill logins, verification codes and passkeys from Apple's Passwords in a cleaner panel, and save new ones
without leaving the page. It talks to the same Apple helper (`PasswordManagerBrowserExtensionHelper`) as
Apple's own extension, which it replaces, and adds Hide My Email, QR scanning and per-site password rules.

## Features
- **Fill and codes** — pick a login or code from a panel under the field; it gets out of the way by itself.
- **New logins from the page** — get a strong password on sign-up forms, saved through Passwords' own prompt.
- **＋ New password** — make, save and fill a login from the popup, with or without a user name.
- **Verification codes without the app** — add one from a QR code, a screenshot or a setup key, with a live preview.
- **Passkeys** — sign in with a passkey from the same panel instead of the browser's menu.
- **Search** — type a site, or just `github`, in the popup to copy or fill its logins.
- **Password rules** — suggestions follow each site's rules, and you can set length and characters per site.
- **Hide My Email** — create or reuse an address right in the email box, next to your own emails.
- **Notes and local pages** — open Passwords' own sheet, already filled in, for what a browser can't save.
- **Settings** — manage Hide My Email addresses, the browser's own suggestions, remembered emails and the log.
- **Stays paired** — no new PIN every time the browser recycles its background worker.

More on each one, and the known limits: [docs/FEATURES.md](docs/FEATURES.md).

## Install
1. Download `honeycrisp-x.y.z.zip` from [Releases](../../releases/latest) and unzip it. Move the folder
   somewhere it can stay (for example `~/Applications/honeycrisp`): the browser loads it from there every time.
2. Open `chrome://extensions` (`brave://extensions` in Brave). If **iCloud Passwords** is installed, remove it (this replaces it; see why below).
3. Turn on **Developer mode** (top right), click **Load unpacked**, and choose the unzipped folder.
4. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to **Honey Crisp**.
5. Click its icon, then **Connect**. Type the 6-digit code from the macOS notification.

Requires **macOS 14** or later, signed in to iCloud with Passwords (iCloud Keychain) turned on, and
Google Chrome or Brave. Hide My Email also needs iCloud+.

**Shortcuts:** ⌘⇧U opens the popup, ⌘⇧K scans for a 2FA QR code. Change them in `chrome://extensions/shortcuts`.

**Updating:** download the new zip, replace the folder's contents with the new ones, and click the reload
arrow on the extension in `chrome://extensions`. Your settings stay. Browsers don't update unpacked
extensions on their own.

**Going back:** remove this extension and install iCloud Passwords from the Chrome Web Store.

**Why it replaces Apple's extension:** macOS's Passwords helper only talks to Apple's extension ID, and
only a browser may start it. This extension uses the public key from Apple's manifest to get that same ID
(`pejdijmoenmkgeppbflobdenhhabjlaj`), so the two can't be installed side by side, and it can't go on the
Chrome Web Store.

## Releasing
```bash
scripts/release.sh 1.0.0
```
Sets the version, builds the zip, checks it, tags, and publishes a GitHub Release.

## How it works
- `src/background/` — the connection to Apple's helper: pairing, encryption, and iCloud.com for Hide My Email.
- `src/content/` — finds login fields and shows the panel.
- `src/popup/` and `src/options/` — the popup and the settings page.
- `src/lib/` — password generation, one-time codes and QR reading.
- `test/` — pages that run the interface against fake data.

There is no build step. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers running from a clone, testing and
debugging, and [docs/PROTOCOL.md](docs/PROTOCOL.md) describes the helper's protocol.

## License
MIT (see [LICENSE](LICENSE)). Vendored: `src/lib/jsQR.js` (Apache-2.0) and `src/lib/password-rules.json`
(MIT, Apple), each with its own license file.

---
Honey Crisp is not made by, affiliated with or endorsed by Apple Inc. iCloud is a trademark of Apple Inc.
