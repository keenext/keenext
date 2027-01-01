import type { Kdbx } from 'kdbxweb'

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entryByTitle, newDatabase } from '../helpers/databases.ts'
import { createCredentials, DatabaseOpenError, openDatabase, saveDatabase, UnreadableSaveError } from '@/core/database'
import { createEntry, emptyDraft } from '@/core/entries'
import { ConflictError } from '@/core/session'
import { touchRecent } from '@/services/api'
import { createFile } from '@/services/webdav'
import { useSettingsStore } from '@/stores/settings'
import { DatabaseLockedError, useVaultStore } from '@/stores/vault'

/** The file behind the one database these tests open, in place of WebDAV. */
const file = vi.hoisted(() => ({
	data: new ArrayBuffer(0),
	version: 0,
	duringNextWrite: undefined as (() => void) | undefined,
}))

vi.mock('@/services/webdav', () => ({
	StorageError: class extends Error {},
	createFile: vi.fn(),
	NextcloudFileStorage: class {
		readonly currentPath = '/Test.kdbx'
		constructor(readonly fileId: number) {}

		async read() {
			return { data: file.data.slice(0), etag: `v${file.version}` }
		}

		async write(data: ArrayBuffer, etag: string) {
			if (etag !== `v${file.version}`) {
				throw new ConflictError()
			}
			file.duringNextWrite?.()
			file.duringNextWrite = undefined
			file.data = data.slice(0)
			file.version++
			return { etag: `v${file.version}` }
		}
	},
}))
vi.mock('@/services/api', () => ({
	DEFAULT_SETTINGS: { autosave: false, rememberKeyFile: false },
	getFileInfo: async (fileId: number) => ({ fileId, name: 'Test.kdbx', path: '/Test.kdbx', size: 0, mtime: 0, etag: '', writable: true }),
	getRecent: async () => [],
	touchRecent: vi.fn(async () => []),
	saveSettings: vi.fn(),
}))
vi.mock('@nextcloud/initial-state', () => ({ loadState: (_app: string, _key: string, fallback: unknown) => fallback }))
vi.mock('@nextcloud/dialogs', () => ({ showError: vi.fn(), showInfo: vi.fn(), showSuccess: vi.fn() }))
vi.mock('@/services/clipboard', () => ({ clearPendingSecret: vi.fn() }))
vi.mock('@/services/icons', () => ({ releaseIcons: vi.fn() }))
vi.mock('@/l10n', () => ({ t: (_app: string, text: string) => text }))

async function stored(): Promise<Kdbx> {
	return openDatabase(file.data.slice(0), createCredentials({ password: 'test' }))
}

async function unlocked() {
	const vault = useVaultStore()
	await vault.openFile(1)
	await vault.unlock('1', { password: 'test' })
	return vault
}

function addEntry(vault: ReturnType<typeof useVaultStore>, title: string): void {
	vault.change('1', (db) => createEntry(db, db.getDefaultGroup(), { ...emptyDraft(), title }))
}

describe('vault store: locking', () => {
	beforeEach(async () => {
		setActivePinia(createPinia())
		file.data = await saveDatabase(newDatabase())
		file.version = 0
		file.duringNextWrite = undefined
	})

	it('saves pending changes before locking', async () => {
		const vault = await unlocked()
		addEntry(vault, 'First')
		expect(await vault.lock('1')).toBe(true)
		expect(vault.databases[0]!.session).toBeNull()
		const db = await stored()
		expect(() => entryByTitle(db, 'First')).not.toThrow()
	})

	it('also saves a change made while the save before locking was under way', async () => {
		const vault = await unlocked()
		addEntry(vault, 'First')
		file.duringNextWrite = () => addEntry(vault, 'Second')
		expect(await vault.lock('1')).toBe(true)
		expect(vault.databases[0]!.session).toBeNull()
		const db = await stored()
		expect(() => entryByTitle(db, 'First')).not.toThrow()
		expect(() => entryByTitle(db, 'Second')).not.toThrow()
	})

	it('copes with two lock requests at once', async () => {
		const vault = await unlocked()
		addEntry(vault, 'First')
		expect(await Promise.all([vault.lock('1'), vault.lock('1')])).toEqual([true, true])
		expect(vault.databases[0]!.session).toBeNull()
	})
})

describe('vault store: overlapping calls', () => {
	beforeEach(async () => {
		setActivePinia(createPinia())
		file.data = await saveDatabase(newDatabase())
		file.version = 0
		vi.mocked(touchRecent).mockClear()
	})

	it('opens one tab when the file is opened twice at once', async () => {
		const vault = useVaultStore()
		await Promise.all([vault.openFile(1), vault.openFile(1)])
		expect(vault.databases).toHaveLength(1)
		expect(vault.activeId).toBe('1')
	})

	it('drops an unlock that finishes after its tab was closed and opened again', async () => {
		const vault = useVaultStore()
		await vault.openFile(1)
		const unlocking = vault.unlock('1', { password: 'test' })
		await vault.close('1')
		await vault.openFile(1)
		await unlocking
		expect(vault.isUnlocked('1')).toBe(false)
		expect(touchRecent).not.toHaveBeenCalled()
	})

	it('keeps the first session when unlocked twice at once', async () => {
		const vault = useVaultStore()
		await vault.openFile(1)
		await Promise.all([vault.unlock('1', { password: 'test' }), vault.unlock('1', { password: 'test' })])
		expect(vault.isUnlocked('1')).toBe(true)
		expect(touchRecent).toHaveBeenCalledTimes(1)
	})

	it('lets a lock asked for while the key is derived win over the unlock', async () => {
		const vault = useVaultStore()
		await vault.openFile(1)
		const unlocking = vault.unlock('1', { password: 'test' })
		expect(await vault.lock('1')).toBe(true)
		await unlocking
		expect(vault.isUnlocked('1')).toBe(false)
		expect(touchRecent).not.toHaveBeenCalled()

		await vault.unlock('1', { password: 'test' })
		expect(vault.isUnlocked('1')).toBe(true)
	})

	it('lets a lock asked for while the key file is loaded win over the unlock', async () => {
		const vault = useVaultStore()
		await vault.openFile(1)
		await vault.unlock('1', async () => {
			await vault.lockAll()
			return { password: 'test' }
		})
		expect(vault.isUnlocked('1')).toBe(false)
	})

	it('locks open databases when idle, but does not drop an unlock under way', async () => {
		const vault = useVaultStore()
		await vault.openFile(1)
		const unlocking = vault.unlock('1', { password: 'test' })
		await vault.lockIdle()
		await unlocking
		expect(vault.isUnlocked('1')).toBe(true)

		await vault.lockIdle()
		expect(vault.isUnlocked('1')).toBe(false)
	})

	it('adds a new database locked if locking was asked for while it was created', async () => {
		const vault = useVaultStore()
		vi.mocked(createFile).mockResolvedValue({ etag: 'v0', fileId: 2 })
		const options = { directory: '/', name: 'New', credentials: { password: 'test' } }
		const creating = vault.create(options)
		await vault.lockAll()
		await creating
		expect(vault.activeId).toBe('2')
		expect(vault.isUnlocked('2')).toBe(false)

		vi.mocked(createFile).mockResolvedValue({ etag: 'v0', fileId: 3 })
		await vault.create(options)
		expect(vault.isUnlocked('3')).toBe(true)
	})

	it('refuses a change meant for a session that was locked since, also after a fresh unlock', async () => {
		const vault = await unlocked()
		const before = vault.databases[0]!.session!
		await vault.lock('1')
		expect(() => addEntry(vault, 'While locked')).toThrow(DatabaseLockedError)

		await vault.unlock('1', { password: 'test' })
		const mutation = vi.fn()
		expect(() => vault.change('1', mutation, before)).toThrow(DatabaseLockedError)
		expect(mutation).not.toHaveBeenCalled()
		expect(vault.databases[0]!.dirty).toBe(false)
		vault.change('1', mutation, vault.databases[0]!.session!)
		expect(mutation).toHaveBeenCalledOnce()
	})

	it('reports a locked or closed database as not unlocked', async () => {
		const vault = await unlocked()
		expect(vault.isUnlocked('1')).toBe(true)
		await vault.lock('1')
		expect(vault.isUnlocked('1')).toBe(false)
		await vault.close('1')
		expect(vault.isUnlocked('1')).toBe(false)
	})
})

describe('vault store: master key change', () => {
	beforeEach(async () => {
		setActivePinia(createPinia())
		file.data = await saveDatabase(newDatabase())
		file.version = 0
		vi.mocked(touchRecent).mockClear()
	})

	it('forgets the key file remembered before', async () => {
		const vault = await unlocked()
		vault.databases[0]!.keyFile = { fileId: 7, name: 'old.keyx', path: '/old.keyx' }

		vault.keyChanged('1', undefined)

		expect(vault.databases[0]!.keyFile).toBeNull()
		expect(touchRecent).toHaveBeenLastCalledWith(1, null)
	})

	it('remembers the new key file from Nextcloud', async () => {
		const vault = await unlocked()
		useSettingsStore().settings.rememberKeyFile = true
		const keyFile = { fileId: 9, name: 'new.keyx', path: '/new.keyx' }
		vi.mocked(touchRecent).mockResolvedValueOnce([
			{ fileId: 1, name: 'Test.kdbx', path: '/Test.kdbx', size: 0, mtime: 0, etag: '', writable: true, openedAt: 0, keyFile },
		])

		vault.keyChanged('1', 9)

		expect(touchRecent).toHaveBeenLastCalledWith(1, 9)
		await vi.waitFor(() => expect(vault.databases[0]!.keyFile).toEqual(keyFile))
	})
})

describe('vault store: error messages', () => {
	beforeEach(() => {
		setActivePinia(createPinia())
	})

	it('tells a database that unpacks to too much from an unsupported one, on opening and on saving', () => {
		const vault = useVaultStore()
		const tooLarge = new DatabaseOpenError('too-large', 'Database too large')
		expect(vault.describeError(tooLarge)).toBe('This database is too large: unpacked, it exceeds {size} MiB')
		expect(vault.describeError(new UnreadableSaveError({ cause: tooLarge })))
			.toBe('Unpacked, the database would exceed {size} MiB, so the file was left unchanged. To save it, remove large attachments, also from the history of their entries and from the recycle bin.')
		expect(vault.describeError(new UnreadableSaveError({ cause: new DatabaseOpenError('corrupt', 'x') })))
			.toBe('The saved version could not be opened again, so the file was left unchanged')
	})

	it('says that a change was refused because the database was locked', () => {
		expect(useVaultStore().describeError(new DatabaseLockedError())).toBe('The database was locked, so nothing was changed')
	})
})
