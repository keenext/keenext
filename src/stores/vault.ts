import type { Kdbx } from 'kdbxweb'
import type { Raw } from 'vue'
import type { CredentialsInput, OpenOptions } from '@/core/database'
import type { RecentFile } from '@/services/api'

import { showConfirmation, showError, showInfo, showSuccess } from '@nextcloud/dialogs'
import { defineStore } from 'pinia'
import { computed, markRaw, ref } from 'vue'
import { useSettingsStore } from './settings.ts'
import { createCredentials, createDatabase, DatabaseOpenError, MAX_DECOMPRESSED_BYTES, saveDatabase, UnreadableSaveError } from '@/core/database'
import { DatabaseSession } from '@/core/session'
import { t } from '@/l10n'
import { getFileInfo, getRecent, touchRecent } from '@/services/api'
import { clearPendingSecret } from '@/services/clipboard'
import { releaseIcons } from '@/services/icons'
import { createFile, NextcloudFileStorage, StorageError } from '@/services/webdav'

export interface OpenDatabase {
	/** String form of fileId; used as key and in the URL. */
	id: string
	fileId: number
	name: string
	path: string
	writable: boolean
	/** null while locked. Not reactive: kdbxweb objects are mutated in place. */
	session: Raw<DatabaseSession> | null
	/** Mirrors session.revision so views recompute after changes. */
	revision: number
	dirty: boolean
	saving: boolean
	/** Remembered key file for unlocking (Nextcloud file id). */
	keyFile: RecentFile['keyFile']
	selectedGroup: string | null
	selectedEntry: string | null
	query: string
}

export interface UnlockInput extends CredentialsInput {
	/** Set when the key file came from Nextcloud, so it can be remembered. */
	keyFileId?: number
}

/**
 * Credentials, or a function that loads them (a key file from Nextcloud). Loading inside
 * the store lets a lock asked for meanwhile count.
 */
export type UnlockInputSource = UnlockInput | (() => Promise<UnlockInput>)

const AUTOSAVE_DELAY = 1500

/** From `change` on a database that is locked, or no longer holds the session the caller started with. */
export class DatabaseLockedError extends Error {
	constructor() {
		super('Database is locked')
	}
}

function describeError(error: unknown): string {
	if (error instanceof DatabaseLockedError) {
		return t('keenext', 'The database was locked, so nothing was changed')
	}
	if (error instanceof DatabaseOpenError) {
		switch (error.reason) {
			case 'invalid-key': return t('keenext', 'Wrong password or key file')
			case 'corrupt': return t('keenext', 'The file is not a valid KeePass database')
			case 'unsupported': return t('keenext', 'This database format is not supported')
			case 'too-large': return t('keenext', 'This database is too large: unpacked, it exceeds {size} MiB', { size: MAX_DECOMPRESSED_BYTES / 1024 ** 2 })
			case 'costly-kdf': return t('keenext', 'This database asks for an unusually expensive key derivation')
		}
	}
	if (error instanceof StorageError) {
		switch (error.reason) {
			case 'forbidden': return t('keenext', 'You are not allowed to change this file')
			case 'not-found': return t('keenext', 'The file no longer exists')
			case 'locked': return t('keenext', 'The file is locked by another application')
			case 'exists': return t('keenext', 'A file with this name already exists')
			case 'full': return t('keenext', 'There is not enough storage space left on the server')
			case 'timeout': return t('keenext', 'The server did not answer in time')
		}
	}
	if (error instanceof UnreadableSaveError) {
		if (error.cause instanceof DatabaseOpenError && error.cause.reason === 'too-large') {
			return t('keenext', 'Unpacked, the database would exceed {size} MiB, so the file was left unchanged. To save it, remove large attachments, also from the history of their entries and from the recycle bin.', { size: MAX_DECOMPRESSED_BYTES / 1024 ** 2 })
		}
		return t('keenext', 'The saved version could not be opened again, so the file was left unchanged')
	}
	return error instanceof Error ? error.message : String(error)
}

export const useVaultStore = defineStore('vault', () => {
	const databases = ref<OpenDatabase[]>([])
	const activeId = ref<string | null>(null)
	const recent = ref<RecentFile[]>([])
	const autosaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
	/** Lock requests per database, counted so that an unlock can tell one came in while it derived the key. */
	const lockRequests = new Map<string, number>()
	/** `lockAll` calls, for a database being created, which has no id to count under yet. */
	let lockAllRequests = 0

	const active = computed(() => databases.value.find((database) => database.id === activeId.value) ?? null)
	const anyDirty = computed(() => databases.value.some((database) => database.dirty))
	/** The entry editor holds changes that are not applied yet (set by EntryEditor). */
	const editorDirty = ref(false)

	/**
	 * Asks before an action closes the editor with unapplied changes. Automatic
	 * locking does not ask: it would stay unlocked for as long as nobody answers.
	 */
	async function confirmDiscardEdits(): Promise<boolean> {
		if (!editorDirty.value) {
			return true
		}
		const confirmed = await showConfirmation({
			name: t('keenext', 'Discard changes?'),
			text: t('keenext', 'The entry you are editing has changes that are not saved yet.'),
			labelConfirm: t('keenext', 'Discard changes'),
			labelReject: t('keenext', 'Keep editing'),
			severity: 'warning',
		})
		if (confirmed) {
			editorDirty.value = false
		}
		return confirmed
	}

	function find(id: string): OpenDatabase {
		const database = databases.value.find((candidate) => candidate.id === id)
		if (!database) {
			throw new Error(`Database ${id} is not open`)
		}
		return database
	}

	/** Copies session state into the reactive record after anything that may change it. */
	function refresh(database: OpenDatabase): void {
		if (database.session) {
			database.revision = database.session.revision
			database.dirty = database.session.dirty
			const storage = database.session.storage
			if (storage instanceof NextcloudFileStorage) {
				database.path = storage.currentPath
				database.name = storage.currentPath.split('/').pop() ?? database.name
			}
		}
	}

	async function loadRecent(): Promise<void> {
		try {
			recent.value = await getRecent()
		} catch (error) {
			showError(t('keenext', 'Could not load recent databases: {error}', { error: describeError(error) }))
		}
	}

	/** Adds a (locked) tab for the file, or switches to it if already open. */
	async function openFile(fileId: number): Promise<void> {
		const id = String(fileId)
		const isOpen = () => databases.value.some((database) => database.id === id)
		const info = isOpen() ? undefined : await getFileInfo(fileId)
		// Checked again: a second click may have opened the file while this one waited.
		if (info && !isOpen()) {
			const remembered = recent.value.find((file) => file.fileId === fileId)
			databases.value.push({
				id,
				fileId,
				name: info.name,
				path: info.path,
				writable: info.writable,
				session: null,
				revision: 0,
				dirty: false,
				saving: false,
				keyFile: remembered?.keyFile ?? null,
				selectedGroup: null,
				selectedEntry: null,
				query: '',
			})
		}
		activeId.value = id
	}

	async function unlock(id: string, source: UnlockInputSource, options: OpenOptions = {}): Promise<void> {
		const database = find(id)
		const storage = new NextcloudFileStorage(database.fileId, database.path)
		const locksBefore = lockRequests.get(id) ?? 0
		const input = typeof source === 'function' ? await source() : source
		const session = await DatabaseSession.open(storage, createCredentials(input), options)
		if (!databases.value.includes(database) || database.session || (lockRequests.get(id) ?? 0) !== locksBefore) {
			// Closed, unlocked by another call, or asked to lock (Ctrl+L, tab hidden) since.
			return
		}
		database.session = markRaw(session)
		database.selectedGroup ??= session.db.getDefaultGroup().uuid.id
		refresh(database)
		if (session.repairedDuplicates > 0) {
			showInfo(t('keenext', '{name} held some entries or groups twice. Each now appears once; other versions of an entry are in its history.', { name: database.name }))
			scheduleAutosave(database)
		}

		rememberOpened(database, input.keyFileId)
	}

	/** Moves the database to the top of the recent list with its key file, if the user lets KeeNext remember it. */
	function rememberOpened(database: OpenDatabase, keyFileId: number | undefined): void {
		const { settings } = useSettingsStore()
		touchRecent(database.fileId, settings.rememberKeyFile ? (keyFileId ?? null) : null)
			.then((files) => {
				recent.value = files
				database.keyFile = files.find((file) => file.fileId === database.fileId)?.keyFile ?? null
			})
			.catch(() => undefined)
	}

	/**
	 * After a saved change of the master key: unlocking offers the new key file, or none,
	 * instead of the one remembered before.
	 */
	function keyChanged(id: string, keyFileId: number | undefined): void {
		const database = find(id)
		database.keyFile = null
		rememberOpened(database, keyFileId)
	}

	/**
	 * Locks after saving pending changes. Returns false (and stays unlocked) if
	 * saving failed, so nothing is lost silently.
	 */
	async function lock(id: string): Promise<boolean> {
		const database = find(id)
		lockRequests.set(id, (lockRequests.get(id) ?? 0) + 1)
		const session = database.session
		if (!session) {
			return true
		}
		// A save covers what was changed before it started; an edit made while it ran needs another.
		while (session.dirty) {
			if (!(await save(id))) {
				return false
			}
		}
		if (database.session !== session) {
			// Locked meanwhile by another call (idle timer, tab hidden, Ctrl+L).
			return database.session === null
		}
		clearTimeout(autosaveTimers.get(id))
		releaseIcons(session.db)
		database.session = null
		database.selectedEntry = null
		database.query = ''
		database.revision = 0
		clearPendingSecret()
		return true
	}

	/** On request (Ctrl+L, tab hidden): also drops an unlock under way, and locks a database being created. */
	async function lockAll(): Promise<void> {
		lockAllRequests++
		await Promise.all(databases.value.map((database) => lock(database.id)))
	}

	/** For the idle timer: leaves an unlock under way alone, as its key derivation may outlast the idle limit. */
	async function lockIdle(): Promise<void> {
		await Promise.all(databases.value.filter((database) => database.session).map((database) => lock(database.id)))
	}

	async function close(id: string): Promise<boolean> {
		if (!(await lock(id))) {
			return false
		}
		databases.value = databases.value.filter((database) => database.id !== id)
		if (activeId.value === id) {
			activeId.value = databases.value[0]?.id ?? null
		}
		return true
	}

	/** Selecting a group leaves search mode, like clicking a group in KeePassXC. */
	function select(id: string, selection: { group?: string | null, entry?: string | null }): void {
		const database = find(id)
		if (selection.group !== undefined) {
			database.selectedGroup = selection.group
			database.query = ''
		}
		if (selection.entry !== undefined) {
			database.selectedEntry = selection.entry
		}
	}

	/**
	 * `select` for navigation that may take the entry away from an open editor: asks
	 * first if it has unapplied changes. False if the user keeps editing.
	 */
	async function selectAsking(id: string, selection: { group?: string | null, entry?: string | null }): Promise<boolean> {
		const closesEditor = id === activeId.value
			&& selection.entry !== undefined
			&& selection.entry !== find(id).selectedEntry
		if (closesEditor && !(await confirmDiscardEdits())) {
			return false
		}
		select(id, selection)
		return true
	}

	function search(id: string, query: string): void {
		find(id).query = query
	}

	/**
	 * For an action that waited for the user, such as a confirmation: locking does not
	 * wait for open dialogs, and `change` throws on a locked database.
	 */
	function isUnlocked(id: string): boolean {
		return Boolean(databases.value.find((database) => database.id === id)?.session)
	}

	/**
	 * The only way views modify a database: runs `mutation`, records the change
	 * and schedules autosave. A caller that awaited something since it read the
	 * database passes the session it read, so that a lock and a fresh unlock in
	 * between do not get the change.
	 */
	function change<T>(id: string, mutation: (db: Kdbx) => T, session?: DatabaseSession): T {
		const database = find(id)
		if (!database.session || (session && database.session !== session)) {
			throw new DatabaseLockedError()
		}
		const result = mutation(database.session.db)
		database.session.markChanged()
		refresh(database)
		scheduleAutosave(database)
		return result
	}

	function scheduleAutosave(database: OpenDatabase): void {
		if (!useSettingsStore().settings.autosave || !database.writable) {
			return
		}
		clearTimeout(autosaveTimers.get(database.id))
		autosaveTimers.set(database.id, setTimeout(() => void save(database.id), AUTOSAVE_DELAY))
	}

	async function save(id: string): Promise<boolean> {
		const database = find(id)
		const session = database.session
		if (!session) {
			return false
		}
		clearTimeout(autosaveTimers.get(id))
		database.saving = true
		try {
			const result = await session.save()
			if (result.pulled) {
				showSuccess(t('keenext', 'Changes made elsewhere were merged into {name}', { name: database.name }))
			}
			return true
		} catch (error) {
			showError(t('keenext', 'Could not save {name}: {error}', { name: database.name, error: describeError(error) }))
			return false
		} finally {
			database.saving = false
			refresh(database)
		}
	}

	/**
	 * Picks up changes made elsewhere; silent unless something was merged. Writes local
	 * changes only with autosave on: with it off, only saving or locking writes.
	 */
	async function sync(id: string): Promise<void> {
		const database = find(id)
		const session = database.session
		if (!session || database.saving) {
			return
		}
		try {
			const result = await session.sync({ push: useSettingsStore().settings.autosave && database.writable })
			if (result.pulled && (result.pushed || session.dirty)) {
				showSuccess(t('keenext', 'Changes made elsewhere were merged into {name}', { name: database.name }))
			}
		} catch {
			// Polling is best-effort; explicit saves report errors.
		} finally {
			refresh(database)
		}
	}

	async function syncAll(): Promise<void> {
		await Promise.all(databases.value.filter((database) => database.session).map((database) => sync(database.id)))
	}

	async function create(options: { directory: string, name: string, credentials: UnlockInputSource }): Promise<void> {
		const locksBefore = lockAllRequests
		const credentials = typeof options.credentials === 'function' ? await options.credentials() : options.credentials
		const fileName = options.name.endsWith('.kdbx') ? options.name : `${options.name}.kdbx`
		const title = fileName.replace(/\.kdbx$/, '')
		const path = `${options.directory.replace(/\/$/, '')}/${fileName}`
		const db = createDatabase(title, createCredentials(credentials))
		const { etag, fileId } = await createFile(path, await saveDatabase(db))
		const info = await getFileInfo(fileId)

		const id = String(fileId)
		const session = DatabaseSession.fromCreated(new NextcloudFileStorage(fileId, info.path), db, etag)
		databases.value.push({
			id,
			fileId,
			name: info.name,
			path: info.path,
			writable: info.writable,
			session: lockAllRequests === locksBefore ? markRaw(session) : null,
			revision: session.revision,
			dirty: false,
			saving: false,
			keyFile: null,
			selectedGroup: db.getDefaultGroup().uuid.id,
			selectedEntry: null,
			query: '',
		})
		activeId.value = id
		const { settings } = useSettingsStore()
		recent.value = await touchRecent(fileId, settings.rememberKeyFile ? (credentials.keyFileId ?? null) : null)
	}

	return {
		databases,
		activeId,
		active,
		anyDirty,
		editorDirty,
		confirmDiscardEdits,
		recent,
		loadRecent,
		openFile,
		unlock,
		keyChanged,
		lock,
		lockAll,
		lockIdle,
		close,
		select,
		selectAsking,
		search,
		isUnlocked,
		change,
		save,
		sync,
		syncAll,
		create,
		describeError,
	}
})
