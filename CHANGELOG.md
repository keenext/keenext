# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), the versions [Semantic Versioning](https://semver.org/). How a release is made: [docs/releasing.md](docs/releasing.md).

## [Unreleased]
### Changed
- Updated kdbxweb (our fork) to 3.4.0: custom data with an empty value is kept when saving, as KeePass and KeePassXC keep it, instead of dropped; text dates without a time, such as `2024-01-02`, load; and a KeePass XML file with malformed base64 is reported as not a valid database instead of failing with a browser error.

### Fixed
- An import or a change of database settings that was still running when the database was locked is dropped, also if the database was unlocked again before it finished; it went into the new session without notice. A change refused this way says that the database was locked, instead of the untranslated "Database is locked".
- The unlock form no longer keeps spinning when an unlock is dropped.

### Security
- Locking closes the database's health check, import, export and database settings dialogs. The health check kept showing the titles and paths of weak, reused or breached entries after the lock, and an XML export that was still being built was downloaded after it.
- A lock asked for while a database is being unlocked or created (Ctrl+L, locking when the tab is hidden) wins: the database stays locked when its key file is loaded and the key derivation finishes. The unlock used to override it. The idle timer leaves an unlock under way alone.
- Closing the health check, also by locking, stops a running Have I Been Pwned check. It went on sending hash prefixes until all passwords were looked up.

### Tests
- Store tests for a lock during an unlock, while its key file loads and during the creation of a database, for the idle timer during an unlock, and for a change meant for a session that was locked since; an end-to-end test that locking closes the health check and unlocking does not bring it back (#101); a test that an aborted breach check sends no further requests.

## 0.4.2 – 2026-12-28
### Added
- A threat model: what KeeNext protects against crafted files, co-editors, websites reached by the favicon download, cross-site scripting, the server operator and stolen sessions, and where that protection ends: [docs/threat-model.md](docs/threat-model.md) (#67).

### Changed
- The entry view and the editor read attachment sizes without decrypting the attachments, which they did on every change of the database, leaving decrypted copies in memory.
- The CSV export says to import the file into another password manager rather than open it in a spreadsheet program, which may run a value that starts with `=` as a formula. Values stay unchanged, so passwords starting with `=` or `+` import correctly; the threat model lists the case.
- Updated Vue to 3.5.48, @nextcloud/files to 4.2.1, @nextcloud/l10n to 3.5.0 and axios, which the Nextcloud libraries use for requests, to 1.23.0.
- Development tools: fast-check 5.0.1 for property-based tests, Playwright 1.66.1, @vitejs/plugin-vue 6.1.2, vue-tsc 3.4.3, browserslist 4.30.0, nextcloud/ocp (stable33) of 2026-12-15; in CI setup-php 2.41.0 and upload-pages-artifact 5.0.1.
- Updated kdbxweb (our fork) to 3.3.0, which brings the decompression limit and two merge fixes: merging the same version twice without saving in between no longer drops the other side's edit from an entry's history, and groups the two sides moved into each other stay where the first merge put them. fflate, which unpacks the data, is updated to 0.8.4.
- A database that unpacks to more than 256 MiB no longer opens, even if it did before. KDBX 3.1 stores attachments as text inside the content, where they count from a third more up to more than twice their size, so such a file can reach the limit with about 110 MiB of attachments.

### Fixed
- Opening the same database twice in quick succession opens one tab, not two of which only the last one could be reached.
- An unlock that finishes after its tab was closed, or after another unlock of the same database, is dropped instead of leaving an unlocked copy behind that locking never reaches.
- Deleting an entry or group, or emptying the recycle bin, no longer ends in an error when the database was locked while the confirmation was open; nothing is deleted then.
- Attachments that were added in the editor and then cancelled, or brought in by an import that failed, no longer stay in the database file. An attachment now enters the database when the entry is saved, and saving the database drops attachment data that no entry or history state uses, as KeePassXC does.
- Creating a database no longer waits forever when the server never answers the request for the new file's id; like every other file request it gives up after two minutes.

### Security
- Opening, syncing and importing a database unpack at most 256 MiB: the compressed content and all compressed attachments of one file together. A file of a few kilobytes could unpack to gigabytes and crash the tab, and in a shared database every co-editor could save one; a KeePass XML export needs no key at all. Beyond the limit KeeNext says the database is too large. A save that would unpack to more is refused, so the file stays one that opens.
- Downloading a favicon sends the entry's URL with placeholders filled in only as far as the site and page: user info, query and fragment are left out, and the path as well when a placeholder fills it in. When a placeholder in the user info or the host changes the host name, as `https://{USERNAME}:{PASSWORD}@example.org/` does with a password containing `@` or `/`, nothing is looked up. An address such as `https://example.org/login?user={USERNAME}` told the website, and the server's access logs, the user name, and `{PASSWORD}` the password. Addresses without a scheme are looked up as https, as they open.

### Tests
- Property-based test of merging against KeePassXC: two copies of a database edited at random with the app's own functions (entries and groups created, edited, moved, deleted, history states removed), merged and saved; `keepassxc-cli` has to open the result with the same groups, entries, fields and number of history states (#68). `KEENEXT_PROPERTY_RUNS` sets the number of cases (default 25).
- Store tests for opening and unlocking a database twice at once, and for an unlock that outlasts its tab.
- The binary pool takes an attachment only with its entry, deduplicates it with kdbxweb's hash, drops unused data on save but keeps the attachments of history states and of entries in the recycle bin (KDBX 3.1 and 4), and brings back an attachment that an open editor still holds after a save dropped it.
- The decompression limit for databases, XML imports and saves, and the messages that tell a database that is too large from an unsupported one.
- The address a favicon lookup sends, with placeholders in user info, host, path and query.

## 0.4.1 – 2026-12-22
### Security
- Downloading a favicon follows redirects only to addresses the Nextcloud server may contact. A website could redirect the server's request to a local address, such as a service on the server itself or a cloud metadata endpoint, which Nextcloud refuses when asked directly; answers came back only if they looked like an image (#70).

### Changed
- The switch between password and passphrase in the password generator is one labelled group ("What to generate") for screen readers; it looks as before.
- Updated @nextcloud/files to 4.2.0, which the Files app integration uses.
- Development tools: @nextcloud/eslint-config 9.1.0, ESLint 10.17.0, Playwright 1.66.0, Sass 1.109.0, vue-tsc 3.4.1, @types/node 24.19.5, Psalm 6.21.5.

### Tests
- The favicon lookup is tested with redirects: one request per address with Nextcloud's own redirect handling turned off, a redirect to a local address the client refuses, redirects to other schemes, and the limit of five.
- End-to-end test that generates a passphrase into an entry's password field.
- The end-to-end test of the admin form no longer fails when the form saves more slowly than the test first checks. CI jobs stop after 20 (frontend), 30 (end-to-end) and 15 minutes (backend) instead of GitHub's six hours.

## 0.4.0 – 2026-12-18
### Added
- Admin settings in Administration → Security → KeeNext: the breach check and favicon downloads can be turned off for the whole server (#58); the page then no longer allows connections to api.pwnedpasswords.com and the server refuses favicon lookups. Key files stored in Nextcloud can be refused, so that only key files from the user's device are used (#59). Both stay allowed unless the admin changes them.
- "Create key file" when creating a database or changing its master key writes a KeePass key file (`.keyx`, version 2.0, as KeePassXC creates them) and downloads it to the device, named after the database with date and time; it is never saved to Nextcloud (#60).
- A guide for sharing a database with a group or Team: [docs/sharing.md](docs/sharing.md) (#64).

### Changed
- The key file chooser offers files from the device first. Choosing a key file from Nextcloud warns that the server and everyone the folder is shared with can read it, and unlocking warns when the key file lies in the same folder as the database (#61).
- Unlocking a database warns when Nextcloud keeps no file versions, because a saved change cannot be undone then (#62).

### Fixed
- An entry edited and saved no longer gets a copy of its own current state in the history when changes someone else saved are merged in. Times in memory had milliseconds and the saved ones whole seconds, so the saved copy counted as an older version. Deleting a history state no longer counts as a change of the entry, which brought the same copy back when merging.
- After the master key was changed, unlocking no longer offers the key file remembered for the old key.
- When two people change the same entry within the same second, the other change is no longer lost when merging: it goes into the entry's history (kdbxweb 3.2.0).

## 0.3.0 – 2026-11-30
### Added
- The entry list can be sorted by title, username, URL, creation or modification date or expiry, in either direction, and its second line shows the username, the URL, the modification date or nothing. The choice is kept per browser.
- Search: `_Name:` looks in the additional attribute "Name" (`_"Two words":` for names with spaces), a leading `*` makes a term a regular expression, and `is:weak`, `is:expiring`, `has:totp`, `has:attachment`, `has:tag`, `has:url`, `has:notes` and `has:passkey` filter the list.
- Entries get a text and a background color in the editor, shown as a marker in the list.
- Entries can be excluded from the health check in the editor. KeePassXC's older way of marking them is recognised too. Only KDBX 4.1 stores this, so a KDBX 3.1 or 4.0 database is saved as 4.1 then; the editor says so.
- Pictures of your own can be used as icons for entries and groups; they are scaled down and stored as PNG.
- Images and text files attached to an entry can be previewed.
- Passkeys saved by KeePassXC are shown with their website and username and kept unchanged.
- The database settings can measure how many Argon2 iterations take one second in this browser.
- Leaving the entry editor with changes that are not saved yet asks first: choosing another entry, a group, a new entry, another database, locking or closing it by hand. Closing the tab warns. Locking automatically after inactivity still discards them.
- CSV import reads files separated by semicolons or tabs, files in Windows encoding or UTF-16 and Excel's `sep=` line, as a German Excel saves them, and knows the columns of 1Password, LastPass, Proton Pass and German lists (Titel, Benutzername, Kennwort, Webseite, Bemerkung, Ordner …). When two columns hold the same field, such as Proton Pass' email and username, an empty one no longer overwrites the other; a second, different value is kept as an attribute.

### Changed
- Before writing, saving opens the new version once more. If it does not open, the file on the server stays as it was and an error is shown, instead of a database that can no longer be unlocked replacing it (#39). Saving takes a moment longer, about as long as unlocking.

### Fixed
- With automatic saving turned off, looking for changes made elsewhere (every 60 seconds by default and when returning to the tab) no longer saves your own changes along the way. Changes made elsewhere are still merged in; your changes are written when you save or lock.
- A change made in the moment a save was running is no longer left out when locking right afterwards; locking saves until nothing is pending.
- A history version deleted (or a history limit changed) while a save was running stays that way when changes made elsewhere are merged in afterwards.
- An import that fails half way leaves nothing behind. Before, the new group stayed with the entries read so far and was saved with the next change.
- CSV files with values in a column that has no header import again ("Invalid custom field name"); those values are skipped.
- Downloading a favicon or importing a database with custom icons no longer saves a KDBX 3.1 or 4.0 database as KDBX 4.1, which apps that only read the older format cannot open. An import that brings values only 4.1 stores, such as group tags, says that the database is saved as 4.1 now.

### Security
- An entry whose field refers to itself several times (`{USERNAME}{USERNAME}…`) no longer freezes the tab when its group is shown. At most 100 placeholders are resolved per field; the rest stay as written. Anyone with write access to a shared database could plant such an entry.
- A one-time password entry can ask for at most 10 digits, the longest code TOTP can produce. A crafted entry could ask for a code of any length.
- Downloading a favicon gives up after 20 seconds in total. A website that answered very slowly, a byte every few seconds, could keep the server busy with one lookup for hours; a signed-in user could use that to block the server's PHP workers.

## 0.2.0 – 2026-11-22
### Fixed
- An entry or group that another device moved (and changed on the way) no longer ends up twice after merging, which also made every later merge fail. Databases that already hold an entry or group twice are repaired when they are opened: each keeps the place it was moved to last and the content changed last, the other version goes into the entry's history.
- An entry deleted for good on one device and changed later on another is no longer lost when the two are merged; a group someone added to after its deletion stays as well. What nobody touched since the deletion still goes.
- Merging keeps custom icons that nothing uses at the moment.
- Notes and fields with Windows line breaks (CR LF) keep them when saving; before, the first save turned them into LF throughout the file.
- Databases from apps that leave out a group's search or Auto-Type setting could no longer be opened in KeePassXC after saving here ("invalid value for EnableSearching"). Missing settings are now written with KeePass' defaults, and a missing recycle bin setting as "on", which KeePassXC had read as "off".
- In databases without a recycle bin setting or without a recycle bin, deleting moves to the recycle bin (creating it if needed) instead of deleting for good.
- Deleting a group that contains the recycle bin no longer loses the group, its entries and the bin on the next save. The bin moves to the top level first, then the group goes into it.
- Unlocking with a key file of exactly 32 bytes chosen from the device works again after a first attempt with a wrong password.
- Custom field names are checked the way they are saved, without leading or trailing spaces: " PIN " no longer overwrites "PIN", and "Title " no longer the title.
- The password generator's strength with "at least one of each group" counts exactly the passwords it can make; short passwords were rated too high.
- Saving or loading that the server never answers gives up after a minute (longer for big files) instead of holding up every later save and locking. A full server says so.
- After a master password change whose confirmation from the server got lost, the next save no longer fails with "wrong password".

### Security
- Searching with wildcards (`*`) takes linear time. A pattern like `a*a*b` on an entry with long notes froze the tab for minutes; anyone with write access to a shared database could plant such an entry.

## 0.1.2 – 2026-11-22
### Security
- Tags of entries and groups are read in linear time. A tags field with a long run of spaces made opening the database freeze the browser tab for minutes; creating such a database takes write access to it, for example to a shared one.

## 0.1.1 – 2026-11-22
### Changed
- Updated the Nextcloud interface libraries: notifications appear as Nextcloud's classic toasts again, and the file picker and dialogs come with their upstream fixes.
- Updated hash-wasm, which derives the keys with Argon2, to 4.13.0. The derived keys are unchanged: checked against the previous version and, for Argon2d and Argon2id, against KeePassXC.

## 0.1.0 – 2026-11-06
### Added
- Open and edit KeePass databases (KDBX 3.1, 4.0 and 4.1) stored in Nextcloud, with Argon2d, Argon2id and AES-KDF, AES-256, ChaCha20 and Twofish, password and key file. The master password and the contents never reach the server.
- Open `.kdbx` files from the Files app and create databases from its "New" menu; a list of recently opened databases that follows renames and moves.
- Changes made elsewhere, for example with KeePassXC, are merged instead of overwritten; that includes a cipher or key derivation changed on another device. Databases shared read-only open read-only.
- Groups, search with KeePassXC's syntax, entry history, attachments, tags, favicons, drag and drop between groups.
- One-time codes (TOTP) with a QR code to show and to read, and a password and passphrase generator.
- Health check for weak, reused and expired passwords, with an optional Have I Been Pwned lookup that sends only a 5-character hash prefix.
- Import from CSV, KeePass XML, other databases and the JSON exports of Bitwarden, Passman (with attachments) and Nextcloud Passwords; export as KeePass XML or CSV.
- Database settings: master key, key derivation, cipher, recycle bin and history limits.
- Locking after inactivity, when the tab is hidden and on request; the clipboard is cleared after a delay.
- A warning before opening or importing a database whose key derivation is unusually expensive.
- English and German translations.

This is an alpha release. What is missing is listed in [docs/features.md](docs/features.md).

[Unreleased]: https://github.com/keenext/keenext/compare/v0.4.2...HEAD
