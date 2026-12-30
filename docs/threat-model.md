# Threat model

What KeeNext protects, against whom, and where that protection ends. [SECURITY.md](../SECURITY.md) says what to report and how.

## What is protected

- **Database contents**: titles, usernames, passwords, notes, attachments, history. They exist decrypted only in the memory of the browser tab that unlocked the database.
- **Master key**: master password and key file. Entered in the browser and used there; the password is never stored, a key file from Nextcloud only by its file id (`rememberKeyFile`, on by default).
- **Integrity of the file**: a save must not destroy or silently drop what others saved in the meantime.

The Nextcloud server stores the encrypted `.kdbx` file, serves the app's code and holds metadata: the recent list (file ids, optionally the key file's id), the user settings and the admin switches. The PHP code in `lib/` never receives database contents.

## Trust boundaries

```
 browser tab (trusted while unlocked)            Nextcloud server (stores, serves code)
 ┌──────────────────────────────┐  WebDAV: encrypted file  ┌──────────────────────┐
 │ KeeNext page, kdbxweb,       │ ───────────────────────▶ │ files, file versions │
 │ Argon2 worker                │  OCS: metadata, favicon  │ lib/ (PHP)           │
 └──────────────────────────────┘ ───────────────────────▶ └──────────┬───────────┘
          │ opt-in: 5-char SHA-1 prefix                               │ favicon lookup
          ▼                                                           ▼
   api.pwnedpasswords.com                                     website of an entry
```

The file itself is untrusted input: anyone with write access to it, or to the folder it lies in, decides its content.

## Threats

Each threat lists what an attacker can do, what protects against it today, and what is not covered.

### 1. A crafted database file

Someone gives a user a `.kdbx` file, or replaces one in a shared folder. Without the master key they can only produce a file that fails to open or one encrypted with a key of their own; with it, any content.

Protected by:
- Key derivation settings are read from the header before anything is derived. Above `DEFAULT_KDF_LIMITS` (1 billion AES-KDF rounds; Argon2 memory × iterations above 32 GiB) unlocking and importing ask first (`CostlyKdfWarning`), and background syncs accept nothing costlier than what was confirmed or what the open database uses. Argon2 runs in a worker that is terminated when the user cancels.
- One file unpacks to at most 256 MiB (`MAX_DECOMPRESSED_BYTES`): the GZip-compressed content and all compressed attachments together, checked while unpacking. This covers opening, background syncs and imports, KeePass XML included, which needs no key. A save that would unpack to more is refused, so that the stored file keeps opening.
- The parser is kdbxweb (our fork). It checks the integrity of the header and of every data block (HMACs in KDBX 4, hashes in KDBX 3.1) before it parses the XML, with the browser's `DOMParser`, which loads no external entities or DTDs.
- Content runs in linear time where a crafted value could make it slow: tags, wildcard search, placeholders (at most 10 levels and 100 replacements per field), TOTP (at most 10 digits).
- A file that holds an entry or group twice is repaired when opened, so merging keeps working (`core/repair.ts`).

Not covered:
- A replaced file that the user can still unlock: if someone with write access replaces the database with one encrypted under the same master key, its content is theirs. They need the master key for that, so this is the co-editor case (2).
- Bugs in the parser that are not known yet. The parser is fuzzed in #69.

### 2. A co-editor of a shared database

Everyone who can unlock a shared database has the master key and can read and change everything in it. KeePass has no per-user permissions inside a file.

Protected by:
- Values from the file are shown as text, never as HTML: there is no `v-html` in the code. Entry URLs become links only through `openableUrl()` (`core/urls.ts`), which accepts web, mail, phone, ftp and ssh addresses and rejects `javascript:`, `data:` and `cmd://`.
- Attachments are previewed only as raster images (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, up to 20 MB) or as plain text (up to 1 MB). SVG and HTML are never rendered; other files are only downloaded, never opened in the page.
- Content that would freeze or crash the tab, such as costly key derivation settings or data that unpacks to gigabytes, is handled as in (1): confirmed first or refused. The tabs of the others do not hang or crash, and an earlier version can be restored from the file versions (below).
- Concurrent saves are merged, not overwritten: a save is conditional on the file's ETag, and on a conflict the session merges the other version in. An entry changed after someone else deleted it is kept, and an entry's earlier states go into its history.
- Nextcloud's file versions keep earlier states of the file. Unlocking warns if the Versions app is turned off.

Not covered:
- A co-editor reading, changing or deleting entries, or changing the master key. That is what write access means; a database per audience, or read-only shares for those who only read, limit it. A key per member is not part of KDBX and not planned for 1.0.
- A co-editor saving misleading content, such as a phishing URL in an entry.
- Formulas in a CSV export. A title or note such as `=HYPERLINK(…)` is exported as it is, and a spreadsheet program that opens the file may run it. Escaping it would also change passwords that start with `=`, `+`, `-` or `@`, and another password manager would import them wrongly; the export dialog says to import the file, not to open it in a spreadsheet.
- A co-editor saving a version the others refuse (too large, or with key derivation they do not confirm). Whoever has unsaved changes then can neither save nor lock, because saving first has to merge that version; the changes stay in the open tab until an earlier version is restored. A tab without changes keeps showing the version it has.
- A former member who still knows the master key and can still reach the file. Removing someone means removing the share and changing the master key ([docs/sharing.md](sharing.md)).

### 3. A website reached by the favicon download

"Download favicon" asks the Nextcloud server to fetch the icon of an entry's URL. That website, or anyone who can set an entry's URL, controls what the server is asked to fetch and what comes back.

Protected by:
- Only http(s) addresses are fetched. Requests go through Nextcloud's HTTP client, which refuses local and private addresses and pins the DNS answer it checked. Redirects are followed by KeeNext one request at a time, at most 5, each checked the same way, and only to http(s) addresses.
- The page and each icon are size-limited (512 KB and 256 KB), each request times out after 8 seconds, and one lookup gives up after 20 seconds in total, so a slow server cannot tie up PHP workers. The route is rate-limited to 60 lookups per user and minute.
- An answer is accepted only if its bytes are an image (PNG, ICO, GIF, JPEG, WebP or SVG). The browser decodes it from a blob in an `<img>`, where SVG scripts do not run, and stores it re-encoded as PNG.
- The admin can turn favicon downloads off (Administration → Security → KeeNext); the route then refuses every request.

Not covered:
- The lookup tells the Nextcloud server, and the website, which address the user asked about: the entry's URL without user info, query and fragment, and without its path when placeholders fill it in. When placeholders change the host name (in the host itself, or in user info whose values contain `@` or `/`), nothing is looked up. A URL that is a reference to another entry's URL (`{REF:A@…}`) gives that entry's site.
- An admin who allows local addresses in Nextcloud (`allow_local_remote_servers`) allows them for favicon lookups too.

### 4. Cross-site scripting in the page

A script that runs in the KeeNext page can read every unlocked database and capture the master password as it is typed. That holds for a script from any app on the same Nextcloud origin as well, since same-origin pages can open and script each other.

Protected by:
- The page renders file content only as text (2) and turns URLs into links only after the scheme check.
- Nextcloud's content security policy allows scripts only from the server. KeeNext adds `wasm-unsafe-eval` (Argon2 as WebAssembly), same-origin workers and, unless the admin turned external requests off, connections to `api.pwnedpasswords.com`. KeeNext's code uses no `eval`, no `new Function` and no inline scripts.
- Downloads (attachments, exports, key files) are handed to the browser as blob downloads with `download` set; they are not opened in the page's origin.

Not covered:
- XSS in Nextcloud or in other apps on the same origin. Running Nextcloud on its own domain, without apps one does not trust, limits it.
- Malicious browser extensions with access to the page.

### 5. A curious or compromised server operator

The operator, or someone who took over the server, has the encrypted files, every file version, the metadata and the logs. They also deliver the JavaScript that runs in the user's browser.

Protected by:
- The files are encrypted with keys derived in the browser; the server never sees the master password, a key file's content or the decrypted database. Reading a database takes guessing the master password offline against the key derivation (Argon2 by default).
- Key files: the chooser offers the device first, warns when a key file comes from Nextcloud or lies next to the database, and the admin can refuse key files from Nextcloud entirely. A key file kept off the server makes offline guessing impossible without it.
- The release archive is signed with the app certificate; Nextcloud's code integrity check reports changed app files to the admin.

Not covered:
- Changed code. Whoever controls the server can serve a KeeNext that sends the master password elsewhere, and the integrity check is under their control too. No web app can prevent that; it needs a client that does not come from the server, such as KeePassXC with the file synced by the Nextcloud desktop client. Use KeeNext on a server you trust as much as the device you type the master password on.
- Metadata: which files are databases, when they are opened and saved, file sizes, the recent list, and the addresses asked for favicons.
- A weak master password with the key file stored in Nextcloud.

### 6. A stolen session or a shared device

Someone obtains a user's Nextcloud session (stolen cookie, an app password, a device left signed in) or uses the same browser afterwards.

Protected by:
- A Nextcloud session gives the encrypted files and the metadata, not their contents: every database still needs its master key.
- Databases lock after 15 minutes without input (`lockAfterMinutes`, 0 to 1440), and on request (Ctrl+L, lock button). Locking saves pending changes, drops the decrypted database, closes the dialogs that show or change it, and clears a copied secret from the clipboard. A lock asked for while a database is unlocked or created wins over it; the idle timer does not interrupt an unlock. Locking when the tab is hidden is available (`lockOnHide`), off by default.
- A copied secret is cleared from the clipboard after 20 seconds (`clipboardClearSeconds`).
- Nothing from a database is written to browser storage. `localStorage` holds only the entry list's sorting and the generator's options.

Not covered:
- A device with malware or a keylogger.
- An unlocked tab in the hands of someone else before the lock timer runs out.
- The browser's own password manager: the unlock field is marked as a password field (`current-password`), so the browser may offer to save the master password. On a shared device, decline.
- A key file remembered from Nextcloud: with a stolen session, only the master password is left. Turning off "Remember which key file belongs to a database" or keeping the key file on the device avoids it.
- Memory: the decrypted database is released when locking, but JavaScript cannot wipe memory, so it stays until the browser reuses it. kdbxweb keeps protected fields (passwords) XOR-masked in memory, which keeps them out of plain-text memory dumps but is no protection against code in the page.

## Third parties

- **Have I Been Pwned** (`api.pwnedpasswords.com`): only when the user starts the breach check in the health report. The browser sends the first 5 hex characters of each password's SHA-1 hash and compares the answer locally (k-anonymity). The service sees the user's IP address. The admin can turn it off.
- **Websites of entries**: see (3). The request comes from the Nextcloud server, not from the user's browser.
- No other service is contacted, and there is no telemetry.

## Building and supplying the code

Releases are built from the tagged commit and signed with the app certificate ([docs/releasing.md](releasing.md)). Dependencies are pinned by `package-lock.json` and `composer.lock` and updated with every release. The KDBX code comes from our fork of kdbxweb, released to npm as `@keenext/kdbxweb`. Building releases in CI with provenance and an SBOM is #71.
