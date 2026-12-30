# Features and limits in detail

The short list is in the [README](../README.md).

## Fill and codes
The panel opens under login and code fields. It closes on blur, Esc, a click elsewhere, scrolling out of
view, the field going away, a tab switch, or after a fill. Expired codes refresh on their own.

## New logins from the page
A strong password is suggested on sign-up fields. After a submit, new or changed logins go to Passwords,
which shows its own macOS save/update prompt. Unchanged ones are skipped.

The popup also has **＋ New password**: it pre-fills the site, generates a password, saves, and fills the
page. It saves with the user name left empty if you don't need one.

## Verification codes without the app
Scan the current tab for a QR code, scan the whole screen, upload or paste a screenshot, or paste a setup
key or `otpauth://` link. You get a live preview of the code before it is sent to Passwords.

Adding a code goes through the helper's TOTP-setup request. Passwords may briefly show its own
confirmation sheet.

## Passkeys
On sites that ask for passkey autofill, the browser's own passkey menu is replaced by a "Sign in with a passkey"
row in the panel: macOS shows its Touch ID prompt, then the site signs you in. The browser's built-in password
saving is turned off so it stops competing.

## Search
Type a site in the popup to see its logins. A bare name like `github` also tries github.com, .org, .io and
other common endings. Click to copy or fill. The helper has no "list everything" command, so search looks
up whole domains.

## Password rules
Suggested passwords follow the page's `passwordrules`, or else Apple's list of known site rules
(`src/lib/password-rules.json`, from apple/password-manager-resources, MIT), plus the field's `maxlength`,
`minlength` and `pattern`.

For legacy sites, ⚙︎ in ＋ New password (or "Password options…" in the page panel) sets length and
characters. The choice is remembered per site.

## Notes and local pages
"Add notes or more in Passwords…" opens Passwords' own new-password sheet with the site filled in and the
password copied. On local http pages, where Passwords can't save from the browser, the same sheet is
offered after you submit a form.

- The browser can't send notes to Passwords. ↗ on a login opens Passwords on that site, where Edit adds a
  note; new logins can use Passwords' own sheet.
- Saving from local test pages (`http://localhost`, `http://127.0.0.1`) shows the Passwords dialog but
  stores nothing. Saving over https works.

## Hide My Email and your emails
Email boxes on sign-up and other forms suggest:

- a new Hide My Email address for the site, and any Hide My Email address already used there
- your own addresses: the ones Hide My Email forwards to, user names from Passwords that are emails, and
  emails you've typed into forms (kept in this browser only)

On sign-in forms the panel lists your logins with a "Hide My Email or another email…" row. ✉︎ in ＋ New
password makes a Hide My Email user name. The popup also lists the current site's Hide My Email addresses.

The browser's own email suggestions are turned off on the fields the panel handles; its address autofill
stays on. The browser's saved emails can't be read by extensions, so they aren't in the suggestions.

**How it connects:** Hide My Email uses iCloud.com's private web API (`src/background/icloud.js`), not the
Passwords helper, which has no Hide My Email command. It needs iCloud+ and you signed in to icloud.com in
the same browser, and it can break whenever Apple changes that API. The extension rewrites the Origin header to
icloud.com only for its own background requests, so web pages can't use it.

**Signing in:** when you're signed out, the Hide My Email row opens a small iCloud sign-in window. Once
you're in, it closes and the new address goes into the box you clicked (or the ＋ New password view). Tick
"Keep me signed in". Every 45 minutes the extension checks in with iCloud.com so the session doesn't lapse
from disuse; Apple can still end it, and then you sign in again the same way.

## Settings
Open them with ⚙︎ in the popup, or Extension options:

- turn Hide My Email on or off
- see, search, rename, deactivate, reactivate and delete your Hide My Email addresses
- turn the browser's own suggestions back on everywhere or for chosen sites
- forget remembered emails
- reset per-site password options
- turn the detailed log on or off, and copy the log

## Staying paired
The native port stays open, so the browser doesn't drop the session and ask for a new PIN every time its
background worker is recycled.

## Protocol changes
Apple's extension isn't updated here. If a macOS update changes the protocol, fix it in
[PROTOCOL.md](PROTOCOL.md) and `src/background/`.
