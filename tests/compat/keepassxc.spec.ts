import { ProtectedValue } from 'kdbxweb'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { entryByTitle, newDatabase } from '../helpers/databases.ts'
import { entryHead, exportXml, fixture, fixturesDir, hasKeepassxc, headerVersion, keepassxc, writeTemp } from '../helpers/keepassxc.ts'
import { installArgon2 } from '@/core/crypto'
import { applyDatabaseSettings, createCredentials, createKeyFile, getDatabaseSettings, getKdf, openDatabase, prepareCredentials, saveDatabase, setCredentials } from '@/core/database'
import { applyDraft, attachFile, createEntry, deleteEntry, draftFromEntry, emptyDraft, getField } from '@/core/entries'
import { iconFor, storeIcon } from '@/core/favicons'
import { createGroup } from '@/core/groups'
import { exportCsv, exportXml as exportKeePassXml, importDatabase, loadXmlDatabase, parseCsv } from '@/core/transfer'

const password = 'test'
const keyFilePath = `${fixturesDir}keepassxc-keyfile.keyx`
const ONE_PIXEL_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

const cases = [
	{ file: 'keepassxc-password.kdbx', version: '4.1', auth: { password }, input: { password } },
	{ file: 'keepassxc-password-keyfile.kdbx', version: '3.1', auth: { password, keyFile: keyFilePath }, input: { password, keyFile: fixture('keepassxc-keyfile.keyx') } },
	{ file: 'keepassxc-keyfile-only.kdbx', version: '3.1', auth: { keyFile: keyFilePath }, input: { keyFile: fixture('keepassxc-keyfile.keyx') } },
	{ file: 'keepassxc-argon2id-chacha20.kdbx', version: '4.1', auth: { password }, input: { password } },
	{ file: 'keepassxc-argon2id-twofish.kdbx', version: '4.1', auth: { password }, input: { password } },
	{ file: 'keepassxc-argon2d-chacha20.kdbx', version: '4.1', auth: { password }, input: { password } },
	{ file: 'keepassxc-aeskdf-twofish.kdbx', version: '4.1', auth: { password }, input: { password } },
]

beforeAll(() => installArgon2())

describe.each(cases)('$file (KDBX $version)', ({ file, version, auth, input }) => {
	it('opens', async () => {
		const db = await openDatabase(fixture(file), createCredentials(input))
		expect(`${db.versionMajor}.${db.versionMinor}`).toBe(version)
		expect([...db.getDefaultGroup().allEntries()].length).toBeGreaterThan(0)
	})

	it.runIf(hasKeepassxc)('survives an unmodified save without changes visible to KeePassXC', async () => {
		const original = writeTemp(file, fixture(file))
		const db = await openDatabase(fixture(file), createCredentials(input))
		const resaved = writeTemp(file, await saveDatabase(db))

		expect(exportXml(resaved, auth)).toBe(exportXml(original, auth))
	})
})

describe.runIf(hasKeepassxc)('edits made here, read by KeePassXC', () => {
	const auth = { password }

	it('keeps edits, history, attachments, new groups and deletions', async () => {
		const db = await openDatabase(fixture('keepassxc-password.kdbx'), createCredentials({ password }))
		const github = entryByTitle(db, 'GitHub')
		const draft = { ...draftFromEntry(github), password: 'changed-here', notes: 'Neu: ✓' }
		draft.customFields.push({ key: 'Secret answer', value: 'blue', protected: true })
		await attachFile(db, draft, 'added.txt', new TextEncoder().encode('added here'))
		applyDraft(db, github, draft)

		const group = createGroup(db, db.getDefaultGroup(), 'Neu hier')
		createEntry(db, group, { ...emptyDraft(), title: 'Created here', username: 'me', password: 'pw' })
		deleteEntry(db, entryByTitle(db, 'Hausbank'))

		const path = writeTemp('edited.kdbx', await saveDatabase(db))

		expect(keepassxc('show', path, auth, ['-s', '-a', 'Password', '-a', 'Notes', '-a', 'Secret answer', '/Internet/GitHub']))
			.toBe('changed-here\nNeu: ✓\nblue\n')
		expect(keepassxc('attachment-export', path, auth, ['--stdout', '/Internet/GitHub', 'added.txt'])).toBe('added here')
		expect(keepassxc('attachment-export', path, auth, ['--stdout', '/Internet/GitHub', 'notes.txt'])).toBe('Hello attachment ✓\n')
		expect(keepassxc('show', path, auth, ['-s', '-a', 'Password', '/Neu hier/Created here'])).toBe('pw\n')
		expect(keepassxc('ls', path, auth, ['Papierkorb'])).toContain('Hausbank')

		const xml = exportXml(path, auth)
		const githubXml = xml.slice(xml.indexOf('<Value>GitHub</Value>'))
		expect(githubXml.slice(0, githubXml.indexOf('</History>'))).toContain('gh-secret-2')
	})
})

describe.runIf(hasKeepassxc)('cipher changes made here, read by KeePassXC', () => {
	it.each(['twofish', 'chacha20', 'aes'] as const)('re-encrypts with %s', async (cipher) => {
		const db = await openDatabase(fixture('keepassxc-password.kdbx'), createCredentials({ password }))
		applyDatabaseSettings(db, { ...getDatabaseSettings(db), cipher })
		const path = writeTemp(`${cipher}.kdbx`, await saveDatabase(db))

		const expected = { twofish: 'Twofish', chacha20: 'ChaCha20', aes: 'AES' }[cipher]
		expect(keepassxc('db-info', path, { password })).toContain(expected)
		expect(keepassxc('show', path, { password }, ['-s', '-a', 'Password', '/Internet/GitHub'])).toBe('gh-secret-2\n')
	})
})

describe.runIf(hasKeepassxc)('exports and imports against KeePassXC', () => {
	const auth = { password }

	it('exports CSV with the same content as KeePassXC', async () => {
		const db = await openDatabase(fixture('keepassxc-password.kdbx'), createCredentials({ password }))
		const ours = parseCsv(exportCsv(db))
		const theirs = parseCsv(keepassxc('export', writeTemp('db.kdbx', fixture('keepassxc-password.kdbx')), auth, ['-f', 'csv']))
		const byTitle = (rows: string[][]) => new Map(rows.slice(1).map((row) => [row[1], row]))
		expect(ours[0]).toEqual(theirs[0])
		expect(byTitle(ours)).toEqual(byTitle(theirs))
	})

	it('writes KeePass XML that KeePassXC imports', async () => {
		const db = await openDatabase(fixture('keepassxc-password.kdbx'), createCredentials({ password }))
		const xmlPath = writeTemp('export.xml', new TextEncoder().encode(await exportKeePassXml(db)))
		const imported = `${xmlPath}.kdbx`
		execFileSync('keepassxc-cli', ['import', '-q', '-p', xmlPath, imported], { input: 'test\ntest\n' })
		expect(keepassxc('show', imported, auth, ['-s', '-a', 'Password', '-a', 'Recovery codes', '/Internet/GitHub'])).toBe('gh-secret-2\naaaa-bbbb\ncccc-dddd\n')
	})

	it('imports KeePassXC\'s XML export', async () => {
		const xml = keepassxc('export', writeTemp('db.kdbx', fixture('keepassxc-password.kdbx')), auth, ['-f', 'xml'])
		const target = newDatabase()
		const result = importDatabase(target, target.getDefaultGroup(), 'From KeePassXC', await loadXmlDatabase(xml))
		expect(result.entries).toBe(5)
		expect(getField(entryByTitle(target, 'GitHub'), 'Password')).toBe('gh-secret-2')
	})
})

describe.runIf(hasKeepassxc)('KDBX 4.1 values written here, read by KeePassXC', () => {
	it('saves group tags and a disabled quality check as KDBX 4.1', async () => {
		const db = newDatabase()
		expect(`${db.versionMajor}.${db.versionMinor}`).toBe('4.0')
		const group = createGroup(db, db.getDefaultGroup(), 'Tagged')
		group.tags = ['work', 'shared']
		createEntry(db, group, { ...emptyDraft(), title: 'Excluded', password: 'pw' }).qualityCheck = false
		const data = await saveDatabase(db)

		expect(headerVersion(data)).toBe('4.1')
		const xml = exportXml(writeTemp('kdbx41.kdbx', data), { password })
		expect(xml).toContain('<Name>Tagged</Name><Notes/><Tags>work, shared</Tags>')
		expect(xml).toContain('<QualityCheck>False</QualityCheck>')
	})

	it('raises KDBX 3.1 with group tags to 4.1 and keeps its AES-KDF rounds', async () => {
		const auth = { password, keyFile: keyFilePath }
		const db = await openDatabase(fixture('keepassxc-password-keyfile.kdbx'), createCredentials({ password, keyFile: fixture('keepassxc-keyfile.keyx') }))
		const kdf = getKdf(db)
		expect(kdf.type).toBe('aes')
		createGroup(db, db.getDefaultGroup(), 'Tagged').tags = ['work']
		const data = await saveDatabase(db)

		expect(headerVersion(data)).toBe('4.1')
		const path = writeTemp('upgraded.kdbx', data)
		expect(keepassxc('db-info', path, auth)).toContain(`AES (${(kdf as { rounds: number }).rounds} `)
		expect(exportXml(path, auth)).toContain('<Name>Tagged</Name><Notes/><Tags>work</Tags>')
	})
})

describe.runIf(hasKeepassxc)('display settings and passkeys written here, read by KeePassXC', () => {
	const auth = { password, keyFile: keyFilePath }
	const openKdbx3 = () => openDatabase(fixture('keepassxc-password-keyfile.kdbx'), createCredentials({ password, keyFile: fixture('keepassxc-keyfile.keyx') }))

	it('keeps KDBX 3.1 with colors and an own icon', async () => {
		const db = await openKdbx3()
		expect(`${db.versionMajor}.${db.versionMinor}`).toBe('3.1')
		const icon = iconFor(db, ONE_PIXEL_PNG)
		storeIcon(db, icon)
		createEntry(db, db.getDefaultGroup(), { ...emptyDraft(), title: 'Colored', fgColor: '#aa0000', bgColor: '#00bb00', customIcon: icon.id })
		const data = await saveDatabase(db)

		expect(headerVersion(data)).toBe('3.1')
		const xml = exportXml(writeTemp('colors.kdbx', data), auth)
		const entryXml = entryHead(xml, 'Colored')
		expect(entryXml).toMatch(/<ForegroundColor>#aa0000<\/ForegroundColor>/i)
		expect(entryXml).toMatch(/<BackgroundColor>#00bb00<\/BackgroundColor>/i)
		expect(entryXml).toContain(`<CustomIconUUID>${icon.id}</CustomIconUUID>`)
		expect(xml).toContain(`<UUID>${icon.id}</UUID><Data>${btoa(String.fromCharCode(...ONE_PIXEL_PNG))}</Data>`)
	})

	it('saves KDBX 3.1 as 4.1 when an entry is excluded from the health check', async () => {
		const db = await openKdbx3()
		const entry = createEntry(db, db.getDefaultGroup(), { ...emptyDraft(), title: 'Excluded' })
		applyDraft(db, entry, { ...draftFromEntry(entry), excludeFromReports: true })
		const data = await saveDatabase(db)

		expect(headerVersion(data)).toBe('4.1')
		expect(exportXml(writeTemp('excluded.kdbx', data), auth)).toContain('<QualityCheck>False</QualityCheck>')
	})

	it('keeps a passkey KeePassXC saved when the entry is edited here', async () => {
		const pem = '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg\n-----END PRIVATE KEY-----'
		const db = newDatabase()
		const entry = createEntry(db, db.getDefaultGroup(), { ...emptyDraft(), title: 'Passkey', username: 'jan' })
		// as KeePassXC stores a passkey
		entry.fields.set('KPEX_PASSKEY_RELYING_PARTY', 'example.org')
		entry.fields.set('KPEX_PASSKEY_USERNAME', 'jan')
		entry.fields.set('KPEX_PASSKEY_CREDENTIAL_ID', 'Y3JlZGVudGlhbA')
		entry.fields.set('KPEX_PASSKEY_USER_HANDLE', 'dXNlcg')
		entry.fields.set('KPEX_PASSKEY_PRIVATE_KEY_PEM', ProtectedValue.fromString(pem))
		applyDraft(db, entry, { ...draftFromEntry(entry), title: 'Passkey edited', notes: 'changed here' })
		const path = writeTemp('passkey.kdbx', await saveDatabase(db))

		const attributes = ['KPEX_PASSKEY_RELYING_PARTY', 'KPEX_PASSKEY_USERNAME', 'KPEX_PASSKEY_CREDENTIAL_ID', 'KPEX_PASSKEY_USER_HANDLE', 'KPEX_PASSKEY_PRIVATE_KEY_PEM']
		expect(keepassxc('show', path, { password }, ['-s', ...attributes.flatMap((name) => ['-a', name]), '/Passkey edited']))
			.toBe(`example.org\njan\nY3JlZGVudGlhbA\ndXNlcg\n${pem}\n`)
		expect(exportXml(path, { password })).toContain('<Key>KPEX_PASSKEY_PRIVATE_KEY_PEM</Key><Value ProtectInMemory="True">')
	})
})

describe.runIf(hasKeepassxc)('values from sparse files, written here, read by KeePassXC', () => {
	it('opens groups without searching settings and keeps CR LF and the recycle bin on', async () => {
		const db = newDatabase()
		// as read from a file that leaves these out
		Object.assign(db.meta, { _recycleBinEnabled: undefined })
		const group = createGroup(db, db.getDefaultGroup(), 'Bare')
		Object.assign(group, { icon: undefined, expanded: undefined, enableAutoType: undefined, enableSearching: undefined })
		createEntry(db, group, { ...emptyDraft(), title: 'Windows', notes: 'line 1\r\nline 2' })
		const path = writeTemp('sparse.kdbx', await saveDatabase(db))

		expect(keepassxc('show', path, { password }, ['-s', '-a', 'Notes', '/Bare/Windows'])).toBe('line 1\r\nline 2\n')
		expect(exportXml(path, { password })).toContain('<RecycleBinEnabled>True</RecycleBinEnabled>')
	})
})

describe.runIf(hasKeepassxc)('key files created here', () => {
	it('open a database in KeePassXC without a password', async () => {
		const keyFile = await createKeyFile()
		const db = newDatabase()
		setCredentials(db, await prepareCredentials({ keyFile }))
		const path = writeTemp('created-key.kdbx', await saveDatabase(db))

		expect(keepassxc('ls', path, { keyFile: writeTemp('created.keyx', keyFile) })).toContain('Recycle Bin')
	})
})

describe.runIf(hasKeepassxc)('key files that KeePassXC hashes as a whole', () => {
	it.each([
		['an SVG image', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'],
		['a KeyFile document without key data', '<?xml version="1.0"?><KeyFile><Meta><Version>1.00</Version></Meta></KeyFile>'],
	])('opens a database KeePassXC created with %s', async (_, content) => {
		const keyFile = new TextEncoder().encode(content)
		const keyFilePath = writeTemp('key.file', keyFile)
		const path = `${keyFilePath}.kdbx`
		execFileSync('keepassxc-cli', ['db-create', '-q', '-p', '--set-key-file', keyFilePath, path], { input: 'test\ntest\n' })

		const db = await openDatabase(readFileSync(path), createCredentials({ password, keyFile }))
		expect(db.getDefaultGroup()).toBeTruthy()
	})
})
