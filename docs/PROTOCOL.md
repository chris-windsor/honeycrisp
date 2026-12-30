# iCloud Passwords browser extension <-> native helper protocol

Written from a static reading of Apple's "iCloud Passwords" Chromium extension, version **3.4.1**
(ID `pejdijmoenmkgeppbflobdenhhabjlaj`): `background.js`, `page_popup.js`, `completion_list.js` and
`content_script.js`. Everything here is described in my own words. Field names, enum values and constants
are copied exactly. Where the spec says what the helper sends, that is inferred from how the extension
reads it (see "Uncertainties" at the end).

Conventions:
- "ext" means the extension's background service worker. "helper" means the native host.
- `H()` is SHA-256. `||` is byte concatenation.
- `PAD(x)` is `x` as big-endian bytes, left-padded with zeros to 384 bytes (the length of N).
- `MIN(x)` is `x` as minimal big-endian bytes, with no leading zero bytes.

---

## 1. Native messaging transport

### 1.1 Host

| Item | Value |
|---|---|
| Native host name | `com.apple.passwordmanager` |
| Helper binary (macOS) | `/System/Cryptexes/App/System/Library/CoreServices/PasswordManagerBrowserExtensionHelper.app/Contents/MacOS/PasswordManagerBrowserExtensionHelper` |
| Host manifest (Chrome location, system-wide) | `/Library/Google/Chrome/NativeMessagingHosts/com.apple.passwordmanager.json`, type `stdio`. `allowed_origins` lists only `chrome-extension://pejdijmoenmkgeppbflobdenhhabjlaj/` and `chrome-extension://mfbcdcnpokpoajjciilocoachedjkima/` (the Edge build). |

A replacement extension has a different ID. It needs its own host manifest (and helper) whose
`allowed_origins` includes that ID. Brave reads `~/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/`.

### 1.2 Connection lifecycle

- On startup, ext checks the OS. `navigator.platform === "MacIntel"` passes. So does Windows 10+ or Vista+,
  detected from the UA. Anything else goes to state `IncompatibleOS` and ext shows a one-time alert,
  using local-storage key `hideUnsupportedOSPrompt`.
- ext calls `chrome.runtime.connectNative("com.apple.passwordmanager")` once and keeps a single long-lived
  port (`g_nativeAppPort`). All traffic is `port.postMessage(obj)` / `port.onMessage`, as JSON objects.
- Right after connecting, ext sends `{cmd: 14}` (Hello).
- Every inbound message clears `chrome.storage.local.lastRetryTimestamp`.
- On `onDisconnect`, ext waits 1000 ms and reads `chrome.runtime.lastError.message`:
  - If it is exactly `"Native host has exited."` and the last retry was more than 5000 ms ago (or never),
    ext sets `lastRetryTimestamp = Date.now()` and reconnects (connect, listeners, Hello again).
  - Otherwise it clears `lastRetryTimestamp` and goes to state `NativeSupportNotInstalled`.
- If `connectNative` throws, state becomes `NativeSupportNotInstalled`.
- When the popup opens in `NativeSupportNotInstalled`, it sends
  `tryToEstablishNativeConnectionInResponseToUserActivatingPopup` after 50 ms. ext then sets
  `lastRetryTimestamp` and reconnects.
- `chrome.runtime.onSuspend` sends `{cmd: 0}` (EndOp).

### 1.3 Message envelope

Every message is a JSON object with a numeric `cmd`. The other top-level fields depend on direction.

**ext -> helper**

| Field | Type | Notes |
|---|---|---|
| `cmd` | number | Command ID (table below) |
| `msg` | **string** (JSON text) | Used only by `CmdChallengePIN` (2) |
| `payload` | **string** (JSON text) | Used by commands 3, 4, 5, 6, 16, 17. Inside: `{"QID": <string>, "SMSG": <string>}`, or for cmd 3 `{"TID":"CmdSetIconNTitle","URL":<hostname>}` |
| `tabId` | number | Chrome tab ID. The helper should echo it. |
| `frameId` | number | Chrome frame ID. The helper should echo it. |
| `url` | string | Present on cmd 4 (hostname) and cmd 5 (the site string). The helper must echo it on cmd 5. |
| others | | Command-specific: `event`, `searchQueryURL`, `newPasswordWithSuggestedURL`, `setUpTOTPPageURL`, `setUpTOTPURI`. Cmd 1984 also has its own `url`. |

`SMSG` is itself a JSON **string** (see section 3), so the encrypted payload is JSON inside a JSON string
inside a JSON message.

**helper -> ext**

| Field | Type | Notes |
|---|---|---|
| `cmd` | number | Same IDs |
| `payload` | **object** (parsed) for cmds 2, 4, 5, 16, 17, 18; **string** for cmd 3 | For encrypted replies: `{"SMSG": <string or object>}`. `parseSMSG` accepts either a JSON string or an already-parsed object. For cmd 2: `{"QID":"m0"|"m2","PAKE":<base64>}`. |
| `capabilities` | object | Hello (14) reply only |
| `tabId`, `frameId` | number | Echoed from the request. ext uses them to route results. |
| `url` | string | Required on cmd 5 replies. It is matched against `Entries[].sites`. |
| `STATUS` | number | Top-level only on cmd 3 replies. Encrypted replies carry `STATUS` inside the decrypted payload. |

### 1.4 Command IDs (`Cmd*`)

| Name | Value | Direction actually used by 3.4.1 |
|---|---|---|
| `CmdEndOp` | 0 | ext -> helper (on suspend) |
| `CmdUnused1` | 1 | unused |
| `CmdChallengePIN` | 2 | both directions (PAKE pairing) |
| `CmdSetIconNTitle` | 3 | both |
| `CmdGetLoginNames4URL` | 4 | both |
| `CmdGetPassword4LoginName` | 5 | both |
| `CmdSetPassword4LoginName_URL` | 6 | ext -> helper. Also used for new-account and change-password saves. Reply ignored. |
| `CmdNewAccount4URL` | 7 | Never sent (new accounts go out as cmd 6). Inbound 7 ignored. |
| `CmdTabEvent` | 8 | ext -> helper. Inbound 8 ignored. |
| `CmdPasswordsDisabled` | 9 | helper -> ext (unsolicited) |
| `CmdReloginNeeded` | 10 | helper -> ext (unsolicited) |
| `CmdLaunchiCP` | 11 | ext -> helper ("open iCloud Control Panel", for Windows) |
| `CmdiCPStateChange` | 12 | Defined but no inbound handler (falls to default and is ignored) |
| `CmdLaunchPasswordsApp` | 13 | ext -> helper |
| `CmdHello` | 14 | both |
| `CmdOneTimeCodeAvailable` | 15 | helper -> ext (unsolicited) |
| `CmdGetOneTimeCodes` | 16 | both |
| `CmdDidFillOneTimeCode` | 17 | both |
| `CmdSetUpTOTPGenerator` | 18 | Inbound handler only. ext never sends 18; TOTP setup goes out as cmd 13. |
| `CmdDidCancelPINPairing` | 19 | ext -> helper |
| `CmdOpenURLInSafari` | 1984 | ext -> helper |

### 1.5 Other enums and constants

`QueryStatus` (the `STATUS` field in decrypted replies):
`Success = 0`, `NoResults = 3`. ext treats any other value as an error (see `secdSTATUS` below).

`secdSTATUS` names (from `secdSTATUS2string`): 0 `secdSTATUSsuccess`, 1 `genericError`, 2 `invalidParam`,
3 `itemNotFound`, 4 `failedToDelete`, 5 `failedToUpdate`, 6 `invalidMessageFormat`, 7 `duplicateItem`,
8 `unknownAction`, 9 `invalidSession`.
Error handling (`STATUSErrorReturned`): if ext is in `SessionKeySet`, **any** error status discards the
session and goes to `NotInSession`, so the user must pair again. In other states it only sets the
"unpaired" toolbar icon.

`ACT` values (the action field in encrypted requests):
`actUnknown = -1`, `actDelete = 0`, `actUpdate = 1`, `actSearch = 2`, `actAddNew = 3`, `actMaybeAdd = 4`,
`actGhostSearch = 5`.

`ContextState` (string values, shown to the popup as `state`):
`IncompatibleOS`, `NotInSession`, `NativeSupportNotInstalled`, `CheckEngine`, `ChallengeSent`, `MSG1Set`,
`SessionKeySet`.

`RememberIC` (string values): `NoValueSet`, `UnknownPage`, `DoNotRemember`, `RememberLoginAndPassword`.

`DataState` (defined, unused): `Initial`, `Frame0Processed`, `DataProcessed`.

Form types (`WBSAutoFillFormType*`, numeric):
0 `Undetermined`, 1 `AutoFillableStandard`, 2 `NonAutoFillable`, 3 `AutoFillableLogin`, 4 `NewAccount`,
5 `ChangePassword`, 6 `FoundTOTPURI`.

PAKE `ErrCodes` (strings, internal to ext): `Success`, `InvalidMessage`, `UnexpectedMessage`,
`InvalidSyntax`, `InvalidSessionKey`, `CryptoError`, `InvalidUserName`.

`SecretSessionVersion`: `SRPWithOldVerification = 0`, `SRPWithRFCVerification = 1`.
`MSGTypes`: `MSG0 = 0`, `MSG1 = 1`, `MSG2 = 2`, `MSG3 = 3`.

`TabEvent.event`: `1` = a tab was activated, or the focused window changed (sent with the active tab's ID).
`0` = a tab was removed.

Other constants: `scriptVersion = appVersion = "1.0"`.
`AmountOfTimeToBlockRefreshForNativeAppDisconnection = 5000` ms.
Native-support download URL: `https://support.apple.com/kb/DL1455` by default, `https://www.apple.com/macos` on a Mac,
and `ms-windows-store://pdp/?productid=9PKTQ5699M62` on Windows 10+.

---

## 2. Hello, capabilities and pairing (SRP-6a style PAKE)

### 2.1 Hello

- ext -> helper: `{"cmd":14}`
- helper -> ext: `{"cmd":14,"capabilities":{...}}`. If `capabilities` is missing, ext uses the defaults below.

`DefaultCapabilities` (all fields the extension reads):

| Key | Default | Meaning / effect |
|---|---|---|
| `shouldUseBase64` | `false` | Encoding of binary values in PAKE and SMSG fields. `false` = hex, `true` = base64. See 2.4. |
| `secretSessionVersion` | `0` | Initial PAKE verification mode. MSG1's `PROTO` overrides it (see 2.3). |
| `canFillOneTimeCodes` | `false` | Allows the completion list to request OTP codes for OTP-looking fields |
| `operatingSystem` | `{}` | `{name: "macos"|"windows", majorVersion: <int>, minorVersion?: <int>}`. Used to pick localized strings (keys `<msg>_<os>_<maj>_<min>`, `<msg>_<os>_<maj>`, `<msg>_<os>`, `<msg>`). `name === "macos"` enables the "Open in Safari" and strong-password menu items. |
| `supportsSubURLs` | `false` | Read by the content script (`g_supportsSubURLs`). When true, a URL change alone triggers a re-save. |
| `scanForOTPURI` | `false` | Enables QR / otpauth scanning in pages (combined with "paired") and `setUpTOTP` |
| `canSaveAccountWithEmptyUserName` | `false` | If false, saves with an empty username are dropped |
| `canOpenPasswordsAppToNewPasswordSheet` | `false` | Shows the "Create New Strong Password…" item |

Every Hello reply resets the PAKE state: a new `SecretSession` built from the capabilities, with state
`NotInSession`. ext also forwards `{subject:"hello", capabilities}` to the popup and completion list.

### 2.2 Pairing flow (who sends what)

The **extension is the SRP client**. The secret "password" is the 6-digit PIN, which the helper generates
and shows to the user (a macOS notification or dialog; for Windows, an iCloud for Windows notification).
The helper is the SRP server: it knows the PIN, so it can compute the verifier itself.

```
popup opens, state NotInSession --> popup port: {subject:"challengePIN"}
ext:  state = ChallengeSent
ext -> helper  {cmd:2, msg: JSON.stringify({QID:"m0", PAKE: b64(MSG0), HSTBRSR: "<browserName>"})}
helper shows the PIN to the user
helper -> ext  {cmd:2, payload:{QID:"m0", PAKE: b64(MSG1)}}
ext:  stores PAKE, state = MSG1Set (popup shows 6 PIN boxes)
user types the PIN --> popup: {subject:"userEnteredPIN", pin:"123456"}
ext:  setPin; processes MSG1 -> MSG2
ext -> helper  {cmd:2, msg: JSON.stringify({QID:"m2", PAKE: b64(MSG2)})}
helper -> ext  {cmd:2, payload:{QID:"m2", PAKE: b64(MSG3)}}
ext:  verifies MSG3 -> state = SessionKeySet (toolbar icon "PasswordsToolbar")
      on failure -> new SecretSession, state = NotInSession
```

- `HSTBRSR` is the localized `browserName` message ("Chrome" in en; the Edge build says Edge). It
  identifies the browser to the helper.
- If the popup port disconnects while the state is `MSG1Set` (the user closed the popup without entering
  the PIN), ext sends `{cmd:19}` (DidCancelPINPairing). It then immediately runs the PIN step with an empty
  PIN, which sends an MSG2 that will fail.
- PIN entry: exactly 6 boxes, digits only. Paste strips non-digits. The PIN string is the 6 digits
  concatenated.
- The `PAKE` value on the wire is **standard base64 (with `=` padding) of the UTF-8 JSON text** of the
  MSGn object. This holds in both hex and base64 modes.

### 2.3 PAKE messages

`TID` is the client's session identifier `I`: 16 random bytes (`crypto.getRandomValues`), encoded as
`ENC(MIN(I))` (see 2.4). The **exact TID string** is reused as the SRP username and checked on every
message.

**MSG0** (ext -> helper)
```json
{"TID": "<ENC(I)>", "MSG": 0, "A": "<ENC(MIN(A))>", "VER": "1.0", "PROTO": [0, 1]}
```
- `a` = 32 random bytes (256-bit) read as a big integer. `A = g^a mod N`.

**MSG1** (helper -> ext)
```json
{"TID": "<same TID>", "MSG": 1, "s": "<ENC(salt)>", "B": "<ENC(B)>", "PROTO": 1, "VER": "..."}
```
- Required: `TID` (must equal ext's I, compared as integers), `MSG` (number or numeric string, must be 1),
  `s` (string), `B` (string).
- `PROTO` (number) picks the verification mode. **If `PROTO` is missing or not a number, ext falls back to
  0 (`SRPWithOldVerification`)** even if Hello said 1. Unknown numbers also fall back to 0.
- `VER` is optional and stored only.
- The salt length is up to the helper. ext uses the raw salt bytes as decoded.
- ext's "B ≡ 0 mod N" check is buggy and never fires: it compares a bignum object to `0`. A careful
  implementation should reject `B mod N == 0`.

**MSG2** (ext -> helper)
- RFC mode (`PROTO` = 1): `{"TID": "<TID>", "MSG": 2, "M": "<ENC'(M)>"}`
- Old mode (`PROTO` = 0): `{"TID": "<TID>", "MSG": 2, "v": "<ENC'(Encrypt(Vbytes))>"}`.
  `Encrypt` is the session AES-GCM described in section 3 (output `ct||tag||iv`). `Vbytes` is:
  - hex mode: the UTF-8 text of `"0x" + lowercase hex of v` (no leading zeros, i.e. sjcl `bn.toString()`)
  - base64 mode: `MIN(v)`.

  The helper checks this by decrypting it and comparing it with its own `v`. This proves the client
  derived the same key.

**MSG3** (helper -> ext)
```json
{"TID": "<TID>", "MSG": 3, "ErrCode": 0, "HAMK": "<ENC(HAMK)>"}
```
- `ErrCode` must be the number `0` (strict `!==`). Anything else fails pairing.
- RFC mode: `HAMK` is required and must equal ext's HAMK.
- Old mode: only `ErrCode` is checked.

ext drops any PAKE message whose `TID` doesn't match, or whose `MSG` isn't the one expected next.

### 2.4 Encoding of binary fields (`ENC`)

Set by `capabilities.shouldUseBase64`:

| | hex mode (`false`, default) | base64 mode (`true`) |
|---|---|---|
| `ENC(x)` (TID, A in MSG0, the SMSG `TID`) | `"0x"` + lowercase hex | standard base64 with `=` padding |
| `ENC'(x)` (`M`, `v`, `SDATA`) | lowercase hex **without** `"0x"` | standard base64 with `=` padding |
| Decoding inbound (`s`, `B`, `HAMK`, `TID`, `SDATA`) | hex. Whitespace and `0x` are stripped, so the prefix is optional. | base64. Whitespace and `=` are ignored. |

Integers (`A`, `B`, `I`) are sent as `MIN()` bytes (no leading zero bytes). Received integers are parsed as
unsigned big-endian.

### 2.5 SRP parameters and math (exact)

- **Group**: the RFC 5054 **3072-bit** group, **g = 5** (N = the RFC 3526 / RFC 5054 3072-bit MODP prime,
  `FFFFFFFFFFFFFFFFC90FDAA2...A93AD2CAFFFFFFFFFFFFFFFF`). This is sjcl's `knownGroup(3072)`.
- **Hash**: SHA-256 everywhere.
- **Identity string** `Istr` = the TID string exactly as sent. In hex mode that includes the `"0x"` prefix,
  e.g. `"0x3fa1..."`. In base64 mode it is the base64 text.
- **Password** `P` = the PIN string, e.g. `"123456"`.

```
x   = int( H( salt || H( UTF8(Istr + ":" + P) ) ) )
v   = g^x mod N
k   = int( H( PAD(N) || PAD(g) ) )            # N is already 384 bytes
u   = int( H( PAD(A) || PAD(B) ) )
S   = (B - k*v mod N) ^ (a + u*x) mod N       # client side; reduce the base into [0, N)
K   = H( MIN(S) )                             # NOTE: S is NOT padded; 32-byte result
encKey = K[0:16]                              # AES-128 key
```
Server-side equivalent: `S = (A * v^u)^b mod N`, `B = (k*v + g^b) mod N`.

RFC mode verifiers (an RFC 2945-like construction, with differences):
```
HNxorHg = H(PAD(N)) XOR H(PAD(g))             # NOTE: g is padded to 384 bytes before hashing
M    = H( HNxorHg || H(UTF8(Istr)) || salt || MIN(A) || MIN(B) || K )
HAMK = H( MIN(A) || M || K )
```

Points that differ from the textbook:
1. `K = H(S)` hashes the **minimal** big-endian bytes of S, not `PAD(S)`. About 1 in 256 sessions has a
   leading zero byte, so this matters.
2. `H(g)` in M uses `PAD(g)` (384 bytes), not the single byte `0x05`.
3. `A` and `B` in M and HAMK are **unpadded** (`MIN`). In `u` they **are** padded.
4. The SRP username is the random per-session TID string, including `"0x"` in hex mode. There is no
   account name.
5. Only the first 16 bytes of K are used, as an AES-128 key.
6. The client secret `a` is 256 bits. There is no explicit reduction of `a + u*x`; it is a plain exponent.

### 2.6 Persistence and re-pairing

- **The session key is not persisted.** No `chrome.storage` key holds it, along with I, a, K or anything
  else from SRP. `g_secretSession` lives only in service-worker memory.
- The session is therefore lost, and a new PIN pairing is needed, whenever:
  - the service worker restarts (browser restart, worker eviction, extension reload),
  - the native port reconnects (each Hello reply calls `resetTheSession`),
  - the helper sends `CmdPasswordsDisabled` (9) or `CmdReloginNeeded` (10),
  - any encrypted reply carries an error `STATUS` while paired.
- After a reset, the state is `NotInSession`. Pairing restarts the next time the popup opens (it sends
  `challengePIN` automatically when it sees `NotInSession`). The completion list in an unpaired state
  shows a "click the toolbar button" message, or opens the popup with `chrome.action.openPopup()`, or a
  popup window `page_popup.html?popupWindow=1`.
- The `CmdCheckEstablishSession` content-script subject exists in background but nothing in 3.4.1 sends it.
- Storage keys actually used:
  - `sync`: `enableInPageAutoFill` (default true), `allowExtensionToControlAutoFillSettings` (default true)
  - `local`: `isDark`, `lastRetryTimestamp`, `hideUnsupportedOSPrompt`
  - `session`: `provisionalOperatingSystemFromClientHints` = `{name, majorVersion, minorVersion?}`
- A replacement extension can persist K (e.g. in `chrome.storage.session` to survive worker eviction, or
  `local`). That only helps if your helper also remembers the session keyed by TID. Apple's helper
  presumably does not expect this.

---

## 3. Encrypted messages after pairing (SMSG)

- **Cipher**: AES-128-GCM. Key = `encKey` (first 16 bytes of K). **128-bit tag. No AAD.**
- **IV**: 16 random bytes per message (`crypto.getRandomValues`). The IV is 128 bits, not 96, so GCM
  derives J0 with GHASH, the standard rule for non-96-bit IVs. WebCrypto `AES-GCM` accepts a 16-byte `iv`
  and produces the same result.
- **Byte layout differs by direction:**
  - ext -> helper (`encrypt`): `SDATA = ciphertext || tag(16) || iv(16)` (IV **last**)
  - helper -> ext (`decrypt`): `SDATA = iv(16) || ciphertext || tag(16)` (IV **first**)
- **Plaintext**: UTF-8 JSON text of the request or reply object.
- **SMSG wrapper**: a JSON **string** `{"TID": ENC(I), "SDATA": ENC'(bytes)}`. ext checks inbound `TID` the
  same way as in PAKE: it must equal I, or the message is rejected with `InvalidUserName`.
- **Envelope**: ext sends `payload: JSON.stringify({QID: "<query id>", SMSG: "<SMSG JSON string>"})`.
  The helper replies with `payload: {SMSG: <string|object>, ...}` (ext only reads `SMSG`).

Example, hex mode, ext -> helper (shape only):
```json
{"cmd":4,"url":"example.com","tabId":12,"frameId":0,
 "payload":"{\"QID\":\"CmdGetLoginNames4URL\",\"SMSG\":\"{\\\"TID\\\":\\\"0x9f..\\\",\\\"SDATA\\\":\\\"a1b2..\\\"}\"}"}
```

---

## 4. Commands: requests and responses

The "plain" column is the decrypted SMSG content.

### 4.1 Hello (14). See 2.1.

### 4.2 ChallengePIN (2). See 2.2 / 2.3.

### 4.3 SetIconNTitle (3). Not encrypted.

Sent when the content script reports a page whose best form is `AutoFillableLogin` (3), `NewAccount` (4)
or `ChangePassword` (5):
```json
{"cmd":3,"tabId":T,"frameId":F,"payload":"{\"TID\":\"CmdSetIconNTitle\",\"URL\":\"<hostname>\"}"}
```
(Here `TID` is just a query label, not the session TID.)

Reply: `{"cmd":3,"tabId":T,"frameId":F,"payload":"<RememberIC string>","STATUS":n}`. `payload` is one of
`"DoNotRemember"`, `"RememberLoginAndPassword"`, `"UnknownPage"`, `"NoValueSet"`. `NoValueSet` also runs
the STATUS error path on `STATUS`. ext forwards it to the frame as `{from:"background",
subject:"RememberICSelection", tabId, frameId, theRememberICSelection, capabilities}`.

### 4.4 GetLoginNames4URL (4): list the accounts for a site

```
{cmd:4, url:<hostname>, tabId, frameId, payload: {QID:"CmdGetLoginNames4URL", SMSG}}
plain: {"ACT":5, "URL":"<hostname>"}             (actGhostSearch)
```
Triggered by the popup (for the active frame's hostname) or the completion list.

Reply `{cmd:4, tabId, frameId, payload:{SMSG}}`. Decrypted:
```json
{"STATUS":0,
 "Entries":[{"USR":"alice@example.com","PWD":"Not Included","sites":["example.com"],
             "CDate":"...","ModDate":"...","customTitle":"...","highLevelDomain":"example.com"}],
 "RequiresUserAuthenticationToFill": false}
```
- `Entries` is preferred. As a legacy fallback, ext collects the values of every key containing `Entry_`
  (e.g. `Entry_0`, `Entry_1`), in key sort order.
- Per entry, ext uses `USR`, `PWD`, `sites[0]` (the display domain, and later the `theURL` for
  cmd 5), `customTitle`, and `CDate` or `ModDate`.
- The `RememberIC` selection is computed from the entries, and the **last entry wins**:
  - `USR === "Passwords not saved"` (non-breaking spaces) gives `DoNotRemember` (a "never save
    for this site" record).
  - `PWD === "Not Included"` gives `RememberLoginAndPassword`. **The popup and completion list only list
    accounts in this state**, so the helper should put the placeholder `"Not Included"` in `PWD` instead
    of the real password.
  - Otherwise `UnknownPage`.
- `STATUS:3` (NoResults) gives an empty list. Other statuses go to the error path.
- ext then sends `{from:"background", subject:"users", userNames[], dates[], userVisibleDomains[],
  customTitles[], tabId, frameId, theRememberICSelection, requiresUserAuthenticationToFill}` to the
  popup and completion list.

### 4.5 GetPassword4LoginName (5): fetch one password to fill

The content script sends this after the user picks an account, if the form has a password or
old-password field:
```
{cmd:5, tabId, frameId, url:<theURL>, payload:{QID:"CmdGetPassword4LoginName", SMSG}}
plain: {"ACT":2, "URL":"<theURL>", "USR":"<username>"}       (actSearch)
```
`theURL` is the `sites[0]` value from the chosen entry, not the page URL.

Reply `{cmd:5, tabId, frameId, url:<same theURL>, payload:{SMSG}}`. Decrypted:
`{"STATUS":0, "Entries":[{"USR":..., "PWD":"<real password>", "sites":[...], "highLevelDomain":...}]}`.
ext picks the first entry whose `sites` includes the echoed top-level `url`. It sends the frame
`{from:"background", subject:"fillPassword", tabId, frameId, username: USR, password: PWD, url}` and
remembers `USR` as the last-used username for `highLevelDomain`. NoResults is silent.

### 4.6 SetPassword4LoginName_URL (6): save, update, new account, change password

Content-script subjects `CmdSetPassword4LoginName_URL`, `CmdNewAccount4URL` and
`CmdChangePasswordForLoginName_URL` all become cmd **6** (only while `SessionKeySet`):
```
{cmd:6, tabId, frameId, payload:{QID:"<the content subject>", SMSG}}
plain: {"ACT":4, "URL":"", "USR":"", "PWD":"",
        "NURL":"<host[:port]>", "NUSR":"<username>", "NPWD":"<new password>"}   (actMaybeAdd)
```
- `NUSR` comes from the content script (`theNLogin`). If that is empty, ext uses the "stage 1" username
  saved for this hostname by `SaveStage1LoginName` (two-step logins), and then forgets it.
- For change-password with an empty username, ext first tries the last-used username for the domain
  (subdomain-aware; it strips `www`/`myaccount` prefixes).
- If the username is still empty and `canSaveAccountWithEmptyUserName` is false, nothing is sent.
- The reply (cmd 6) is ignored. The helper is expected to show the save/update prompt itself.

### 4.7 NewAccount4URL (7)

Never sent; see 4.6. A reply with cmd 7 is ignored.

### 4.8 TabEvent (8)

`{cmd:8, tabId, event:1}` is sent on `tabs.onActivated` and `windows.onFocusChanged` (with the active tab).
`{cmd:8, tabId, event:0}` is sent on `tabs.onRemoved`. No payload. Replies are ignored.

### 4.9 GetOneTimeCodes (16)

```
{cmd:16, tabId, frameId, payload:{QID:"CmdGetOneTimeCodes", SMSG}}
plain: {"ACT":5, "TYPE":"oneTimeCodes", "frameURLs":["<frame url>", "<parent url>", ..., "<top url>"],
        "username":"<optional>"}
```
`frameURLs` are full URLs, ordered from the requesting frame up to the top frame.

Reply `{cmd:16, payload:{SMSG}}`. Decrypted:
```json
{"STATUS":0, "RequiresUserAuthenticationToFill":false,
 "Entries":[{"source":"totp","code":"123456","username":"alice","domain":"example.com"}]}
```
ext forwards `{from:"background", subject:"oneTimeCodes", oneTimeCodes: Entries,
requiresUserAuthenticationToFill}` to the popup and completion list. Only entries with
`source === "totp"` are rendered and filled. On NoResults or an error, it forwards an empty list.

### 4.10 DidFillOneTimeCode (17)

Sent when the user picks a TOTP code (`source === "totp"` only):
```
{cmd:17, tabId, frameId, payload:{QID:"CmdDidFillOneTimeCode", SMSG}}
plain: {"ACT":2, "TYPE":"oneTimeCodes", "frameURLs":[...], "username":"<code.username>"}
```
Reply `{cmd:17, tabId, frameId, payload:{SMSG}}`, decrypted `{STATUS, Entries:[...same shape...]}`. ext sends
`{subject:"fillCurrentTOTPCodeIntoForm", oneTimeCodes: Entries}` to the frame. The content script fills
the entry matching the picked `username` and `domain` with `source:"totp"`, using its `code`. In effect,
this is "give me a fresh code at fill time".

### 4.11 LaunchPasswordsApp (13), with TOTP setup

One command, used three ways (no encryption):
- Open the Passwords app: `{cmd:13}`, plus `searchQueryURL:<page url>` if http(s).
- Open the "new password" sheet: `{cmd:13, newPasswordWithSuggestedURL:<page url>}` (if http(s)).
- Set up a TOTP generator: `{cmd:13, setUpTOTPPageURL:<hostname>, setUpTOTPURI:<uri>}`. Sent only if
  `capabilities.scanForOTPURI`.
  - `setUpTOTPURI` is the raw text of an `otpauth:` or `apple-otpauth:` URI, e.g.
    `otpauth://totp/Issuer:account?secret=BASE32&issuer=Issuer&algorithm=SHA1&digits=6&period=30`. It comes
    from a QR code decoded in the page (jsQR on `img`/`svg`/`canvas`) or an `<a href>` with that scheme.
  - `setUpTOTPPageURL` is the page **hostname** (from the context menu or the popup).

No reply is handled.

### 4.12 SetUpTOTPGenerator (18)

There is an inbound handler (decrypt the SMSG, check `STATUS`), but it reads an unset variable, so it
throws and does nothing in 3.4.1. ext never sends 18.

### 4.13 EndOp (0), LaunchiCP (11), DidCancelPINPairing (19), OpenURLInSafari (1984)

`{cmd:0}`, `{cmd:11}`, `{cmd:19}`, `{cmd:1984, url:<full page url>}`. All fire-and-forget.

### 4.14 Inbound-only: PasswordsDisabled (9), ReloginNeeded (10), iCPStateChange (12)

See section 5.

---

## 5. Unsolicited helper -> ext messages

| cmd | ext reaction |
|---|---|
| 9 `CmdPasswordsDisabled`, 10 `CmdReloginNeeded` | New `SecretSession` (state `CheckEngine`, then silently `NotInSession`). Toolbar icon becomes `PasswordsToolbarUnpaired`. The user must pair again. Recommended reaction: drop the key, show unpaired, and re-pair when the user opens the popup. (The popup's `CheckEngine` screen, "open iCloud for Windows", is not normally reached, because the state flips to `NotInSession` immediately.) |
| 15 `CmdOneTimeCodeAvailable` | Look up the active tab and its first frame, then send `GetOneTimeCodes` (16) with no username. The helper pushes this when a new SMS/e-mail code arrives. |
| 12 `CmdiCPStateChange` | No handler (logged, ignored). Safe reaction: re-send Hello or ignore. |
| 14 Hello (if pushed) | Replaces capabilities and resets the session. |
| 3 / 4 / 5 / 16 / 17 | Normally replies. Routed by the echoed `tabId`/`frameId`. |

Anything else is ignored.

---

## 6. Content script and in-extension messaging (summary)

### 6.1 Detection

The content script bundles Apple's WebKit/Safari AutoFill form classifier (`FormMetadata`/`FormMetadataJS`,
with DFA-based label matching in many languages, `autocomplete` tokens, and a `passwordrules` parser).
It classifies every logical form into the `WBSAutoFillFormType` values above, and finds the username,
password, old-password and confirm-password controls by unique IDs.
- **OTP fields**: `ControlLooksLikeOneTimeCodeField` is set when `autocomplete` or the ID contains
  `one-time-code`, or labels match the one-time-code patterns (strong or weak lists), plus
  type/length checks.
- **TOTP setup**: if paired and `scanForOTPURI`, then on mouseover of `img`/`svg`/`canvas`/`a` (roughly
  square, under a max size), it decodes a QR code with jsQR. A valid `otpauth:`/`apple-otpauth:` URI is
  stored in `totpSecretToURI[secret] = uri` and a context menu "Set up verification code" is added. The
  popup then sees form type 6 (`FoundTOTPURI`).
- **Saving**: on detected submission or navigation it sends `CmdSetPassword4LoginName_URL` (login form;
  sent when username, password or URL changed), `CmdNewAccount4URL` or `CmdChangePasswordForLoginName_URL`
  (only when password and confirm match), with `theNLogin`, `theNPassword`, `theNURL` (= `hostname[:port]`).
  Typing a username on a page without a password field sends `SaveStage1LoginName {theLogin}`.

### 6.2 Content -> background (`chrome.runtime.sendMessage`, `from:"content"`)

`readyToReceiveMessages`; `CmdSetIconNTitle {hostPageType, isDark}`; `ThemeChanged {isDark}`;
`SaveStage1LoginName {theLogin}`; `CmdGetPassword4LoginName {tabId, frameId, theLogin, theURL}`;
`CmdSetPassword4LoginName_URL` / `CmdNewAccount4URL` / `CmdChangePasswordForLoginName_URL {theNLogin,
theNPassword, theNURL}`; `fillOneTimeCodeIntoForm {oneTimeCode}`; `CmdAddSetUpTOTPContextMenu {pageURL,
totpSetupURL}`; `CmdRemoveSetUpTOTPContextMenus {url}`; `isCompletionListVisible`; `getCapabilities`
(responds with capabilities). Background ignores `isDark` unless the sender is an http(s) main frame.

### 6.3 Background -> content (`chrome.tabs.sendMessage`, per frame)

`setUp {shouldEnableQRCodeScanning}` (50 ms debounce after frame load, or after `readyToReceiveMessages`);
`runFormMetadataHeuristics`; `enableQRCodeScanner {isEnabled}`; `RememberICSelection`; `fillPassword
{username, password, url}`; `fillCurrentTOTPCodeIntoForm {oneTimeCodes}`;
`getContextAndMetadataForActiveTextField`; `getIFrameInfo {frameId, urlString}`; `isCompletionListVisible`.
These are relayed from the completion list: `fillLoginIntoForm {theRememberICSelection, tabId, frameId,
theLogin, theURL}`, `fillOneTimeCodeIntoForm {oneTimeCode}`.
From the popup: `getPageType`, `getPresetUserNameAndURL`, `getTOTPSetupInfo`, `fillLoginIntoForm`.

On install, background re-injects `content_script.js` into all existing http(s) tabs.

### 6.4 Ports

- `popup`, from `page_popup.html`. Popup -> bg: `getInitialPopupState`,
  `tryToEstablishNativeConnectionInResponseToUserActivatingPopup`, `challengePIN`, `userEnteredPIN {pin}`,
  `GetLoginNames4URL {hostname, tabId, frameId}`, `openPasswordManager {url}`, `startiCloudControlPanel`,
  `SetUpTOTP {theURL, theTOTPURI}`, `openURLInSafari {url}`. Bg -> popup: `hello {capabilities}`,
  `nativeConnectionStateChanged {state, appStoreURL}`, `users {...}`, `oneTimeCodes {...}`.
- `completionList`: the `completion_list.html` iframe (web-accessible) injected by the content script.
  Subjects: `getContextAndMetadataFromContent`, `GetLoginNames4URL`, `getOneTimeCodes {username}`,
  `fillLoginIntoForm`, `fillOneTimeCodeIntoForm`, `dismissCompletionList`, `resizeCompletionList {width,
  height}`, `openPasswordManagerAndDismissCompletionList {url}`,
  `openPasswordsAppToNewPasswordSheetAndDismissCompletionList {url}`, `openURLInSafari {url}`. Bg replies with
  `replyForGetContextAndMetadataFromContent {state, tabId, frameId, url, textFieldMetadata, formMetadata,
  presetUserName, hostname, canFillOneTimeCodes, isIncognito}` and also sends `users`, `oneTimeCodes`,
  `keydown`, `typedUserNameChanged`, `prefersColorSchemeChanged`.
- `completionListDriver` (content script in the focused frame) and a bg -> tab port `completionListLayout`
  (frame 0). These carry `requestCompletionList`, `position`, `show`, `hide`, `resize`, `destroy`,
  `didShow`/`didHide`/`didDestroy` for positioning the overlay across iframes.

### 6.5 Browser settings

On install, and whenever `allowExtensionToControlAutoFillSettings` is true, ext sets
`chrome.privacy.services.passwordSavingEnabled`, `autofillCreditCardEnabled` and `autofillAddressEnabled`
to `false`.

---

## 7. Strong password generation

**The extension does not generate passwords.** There is no generator in any of the four scripts. The only
randomness is in sjcl's PRNG and the SRP/IV `getRandomValues`.

For new-account and change-password fields, the completion list on macOS (`operatingSystem.name ===
"macos"`) instead shows a note ("You can create a strong password in the Passwords app or in Safari") and
offers:
- "Open This Page in Safari": `{cmd:1984, url}`
- "Create New Strong Password…" (only if `canOpenPasswordsAppToNewPasswordSheet`):
  `{cmd:13, newPasswordWithSuggestedURL:<url>}`

The bundled WebKit form code still has `fillControlWithGeneratedPassword` and parses `passwordrules`
into `ControlPasswordRules`, but the extension never uses this to generate a password. If you want local
generation, you have to design it yourself. Apple's Safari format, `xxxxxx-xxxxxx-xxxxxx` (20 characters,
lowercase plus one uppercase and one digit), is general knowledge and is **not** derived from this code.

---

## 8. Uncertainties

1. **Helper-side shapes are inferred.** Reply fields are documented only as far as ext reads them. The
   helper may send more (for example the exact date formats of `CDate`/`ModDate`, and other entry keys).
   Whether replies echo `QID` is unknown; ext ignores it.
2. **Actual capability values from the current macOS helper are unknown.** I couldn't observe whether it
   sends `shouldUseBase64:true` or `secretSessionVersion`/`PROTO = 1`. Support both encodings and both
   verification modes, or control both ends yourself.
3. **Not verified by execution.** Running Apple's code to cross-check the SRP and GCM derivations
   against a reference implementation was blocked in this session. The math in 2.5 and 3 is from a
   careful static reading of the sjcl-based code. Before relying on it, check it with your own test
   vectors. Watch especially: `MIN(S)` in K, `PAD(g)` in M, the `"0x"` inside the hashed TID in hex mode,
   and the IV position differing by direction.
4. Negative intermediate `B - k*v`: sjcl's `mod` handles negatives, so I assume the standard
   `(B - k*v) mod N` in `[0, N)`.
5. Hex mode with odd-length hex strings: ext never produces them for byte values. The helper should send
   even-length hex.
6. The `CmdSetIconNTitle` reply `STATUS` semantics, and when the helper sends `NoValueSet`, are unclear.
7. `CmdiCPStateChange` (12), `CmdLaunchiCP` (11) and the `CheckEngine` state are Windows / iCloud for Windows
   features. Their helper-side meaning is not visible here.
8. `CmdSetUpTOTPGenerator` (18) is broken on the extension side, so its intended reply shape is a guess:
   `{payload:{SMSG}}` with a decrypted `{STATUS}`.
9. Whether the helper's PIN dialog depends on `HSTBRSR`, and whether it rejects unknown browser names, is
   unknown.
10. `TabEvent` `event` values other than 0/1 were not seen. What the helper uses them for is unknown
    (probably UI dismissal or focus tracking).

---

## 9. Observed on the real helper (macOS 27.2, December 2026)

Confirmed by talking to the helper from Brave, not inferred from code:

- Hello capabilities: `shouldUseBase64: true`, `canFillOneTimeCodes`, `scanForOTPURI`,
  `canOpenPasswordsAppToNewPasswordSheet`, `canSaveAccountWithEmptyUserName` all true,
  `operatingSystem: {name: "macos", majorVersion: 27, minorVersion: 2}`. No `secretSessionVersion`.
- MSG1 carries `PROTO: 1`. RFC-style verification with the math in 2.5 pairs successfully, and HAMK matches.
- GetLoginNames4URL replies carry both `Entries` and the legacy `Entry_N` keys. `PWD` is the **real
  password**, not `"Not Included"`. Keep it in the background and never pass it to pages.
- GetOneTimeCodes (16) returns TOTP entries with **`code: null`** (`username` may be empty, `domain` set).
  The code itself only comes from DidFillOneTimeCode (17), which returns the same entry with a
  6-digit `code`. So 16 means "which codes exist" and 17 means "give me the code now".
- SetPassword4LoginName_URL (6): the helper shows its macOS save dialog for every request, but on
  `http://127.0.0.1:8765` and `http://localhost:8765` choosing Save **stored nothing**. The same form
  over https (a trycloudflare.com host) saved. It is unclear whether plain http or a local host is the
  cause. About a second after the request, the helper sends an unsolicited **cmd 4** on the real `tabId`
  whose decrypted body is just `{STATUS:0, RequiresUserAuthenticationToFill}`. It looks the same whether
  or not anything was stored, so it doesn't confirm a save. Send cmd 6 with the real tab and frame ids,
  as Apple's extension does.
