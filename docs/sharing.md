# Sharing a database with a group

For teams, families and clubs: one KeePass database per group, shared through Nextcloud. KeeNext opens a shared `.kdbx` like any other file in your Nextcloud, and KeePassXC, KeePass and KeePassDX open the same file through the desktop or mobile client.

## Set it up

1. Create the database in a folder of your own: Files → **New** → **New KeePass database**, or **New database** in KeeNext.
2. Share the file, or the folder it is in, with a Nextcloud group or Team. Allow editing for everyone who should change entries; a read-only share lets them look entries up and copy them, nothing else.
3. Tell the members the master password over another channel than the share, in person if you can.

One database per group keeps it simple: a KeePass file has no permissions per entry or per folder. Whoever can unlock it sees every entry in it, and whoever can edit the file can change all of them. Split the passwords into several databases where different people should see different things.

## Editing at the same time

Every open database looks for changes made elsewhere: every 60 seconds by default, when you come back to the tab, and on every save. If someone else saved in the meantime, KeeNext merges both versions entry by entry, the way KeePassXC does, instead of overwriting either. When two people change the same entry, the later change wins.

Nextcloud's file versions keep earlier states of the whole file. KeeNext warns when unlocking a database while versions are switched off, because then a saved change cannot be undone. Keep a backup either way.

## Password or key file

A database can be locked with a password, a key file, or both. A key file is only as safe as the place it is kept:

- **Stored in Nextcloud**, it can be read by the server and by everyone the folder is shared with. If it lies next to the database, or in the same share, it protects nothing against them: they have the database and the key file. KeeNext warns when a key file comes from Nextcloud, and more strongly when it lies in the database's folder.
- **Kept on each member's devices**, it is a second factor the server never sees. KeeNext can create one (**Create key file** when creating a database or changing its master key); it is downloaded to the device and never saved to Nextcloud. Hand it to the members outside Nextcloud, and keep a copy: without it the database cannot be opened. A key file from the device has to be chosen again on every unlock, because browsers do not let a page keep access to a local file.

For most groups a good password alone is the simplest choice. Add a key file on the devices when the database is worth more than the convenience.

## Settings for administrators

In **Administration settings → Security → KeeNext**:

- **Allow the breach check and favicon downloads.** The breach check in the health report sends the first 5 characters of each password's SHA-1 hash from the browser to `api.pwnedpasswords.com`; downloading a favicon makes the Nextcloud server fetch the icon from the entry's website. Both only run when a user starts them. Turned off, neither is offered, the server refuses favicon requests and the page no longer allows connections to `api.pwnedpasswords.com`.
- **Allow key files stored in Nextcloud.** Turned off, users can only choose key files from their device, and key files KeeNext remembered from Nextcloud are no longer used. Files already in Nextcloud stay where they are; the setting decides what KeeNext uses, not what users store.

Both are on by default.

## Limits

- The server never receives the master password, key files from the device or the decrypted contents. It does deliver KeeNext's code to the browser: whoever runs the server could change that code. Use a Nextcloud you trust with this, or a desktop client that does not depend on the server.
- There are no permissions inside a database, and no way to take access away from one member except changing the master key and telling the others.
- Signing in with the Nextcloud account password is not possible: the browser never learns it (single sign-on, app passwords), and a shared database has one key for everyone.
