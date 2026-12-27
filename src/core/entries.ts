import type { Kdbx, KdbxBinary, KdbxBinaryWithHash, KdbxEntry, KdbxEntryField, KdbxGroup } from 'kdbxweb'

import { ByteUtils, CryptoEngine, KdbxUuid, ProtectedValue } from 'kdbxweb'

export const StandardField = {
	Title: 'Title',
	UserName: 'UserName',
	Password: 'Password',
	URL: 'URL',
	Notes: 'Notes',
} as const

const standardFieldNames: ReadonlySet<string> = new Set(Object.values(StandardField))

export function isStandardField(key: string): boolean {
	return standardFieldNames.has(key)
}

export type FieldNameProblem = 'empty' | 'reserved' | 'duplicate'

/** By field index. Names are checked trimmed, as they are saved, so " PIN " collides with "PIN". */
export function fieldNameProblems(fields: readonly { key: string }[]): Map<number, FieldNameProblem> {
	const problems = new Map<number, FieldNameProblem>()
	const seen = new Set<string>()
	fields.forEach((field, index) => {
		const key = field.key.trim()
		if (key === '') {
			problems.set(index, 'empty')
		} else if (isStandardField(key)) {
			problems.set(index, 'reserved')
		} else if (seen.has(key)) {
			problems.set(index, 'duplicate')
		}
		seen.add(key)
	})
	return problems
}

export function fieldText(value: KdbxEntryField | undefined): string {
	if (value === undefined) {
		return ''
	}
	return typeof value === 'string' ? value : value.getText()
}

export function getField(entry: KdbxEntry, key: string): string {
	return fieldText(entry.fields.get(key))
}

export interface CustomField {
	key: string
	value: string
	protected: boolean
}

/**
 * `value` carries the data and its hash; a file attached in the editor enters the database's
 * binary pool only when the draft is applied (`writeDraft`).
 */
export interface Attachment {
	name: string
	value: KdbxBinary | KdbxBinaryWithHash
}

/**
 * Plain, editable copy of an entry. The UI edits drafts; only `applyDraft`
 * writes back, so every change goes through history handling.
 */
export interface EntryDraft {
	title: string
	username: string
	password: string
	url: string
	notes: string
	tags: string[]
	/** null = never expires */
	expires: Date | null
	customFields: CustomField[]
	attachments: Attachment[]
	/** KeePass standard icon index */
	icon: number
	/** UUID of a custom icon in the database; takes precedence over `icon` */
	customIcon: string | null
	/** "#rrggbb" as KeePass stores it; null = default */
	fgColor: string | null
	bgColor: string | null
	/** KeePass "QualityCheck" off: left out of the health check and Have I Been Pwned */
	excludeFromReports: boolean
}

/** KeePassXC before 2.7 marked entries with this custom data key instead of QualityCheck. */
const KNOWN_BAD = 'KnownBad'

export function excludedFromReports(entry: KdbxEntry): boolean {
	return entry.qualityCheck === false || entry.customData?.get(KNOWN_BAD)?.value?.toLowerCase() === 'true'
}

const PASSKEY_PREFIX = 'KPEX_PASSKEY_'

/** KeePassXC stores a passkey as attributes; they are kept as they are and not edited here. */
export function isPasskeyField(key: string): boolean {
	return key.startsWith(PASSKEY_PREFIX)
}

export function readPasskey(entry: KdbxEntry): { relyingParty: string, username: string } | undefined {
	if (![...entry.fields.keys()].some(isPasskeyField)) {
		return undefined
	}
	return {
		relyingParty: getField(entry, `${PASSKEY_PREFIX}RELYING_PARTY`),
		username: getField(entry, `${PASSKEY_PREFIX}USERNAME`),
	}
}

export function draftFromEntry(entry: KdbxEntry): EntryDraft {
	const customFields: CustomField[] = []
	for (const [key, value] of entry.fields) {
		if (!isStandardField(key)) {
			customFields.push({ key, value: fieldText(value), protected: value instanceof ProtectedValue })
		}
	}
	return {
		title: getField(entry, StandardField.Title),
		username: getField(entry, StandardField.UserName),
		password: getField(entry, StandardField.Password),
		url: getField(entry, StandardField.URL),
		notes: getField(entry, StandardField.Notes),
		tags: [...entry.tags],
		expires: entry.times.expires ? (entry.times.expiryTime ?? null) : null,
		customFields,
		attachments: [...entry.binaries].map(([name, value]) => ({ name, value })),
		icon: entry.icon ?? 0,
		customIcon: entry.customIcon?.id ?? null,
		fgColor: entry.fgColor || null,
		bgColor: entry.bgColor || null,
		excludeFromReports: excludedFromReports(entry),
	}
}

export type StandardChange = 'title' | 'username' | 'password' | 'url' | 'notes' | 'tags' | 'expires' | 'attachments' | 'icon' | 'color' | 'healthCheck'

export interface EntryChanges {
	standard: StandardChange[]
	/** Names of additional attributes that were added, removed or changed. */
	custom: string[]
}

/** What differs between two states of an entry, for listing in its history. */
export function changedFields(before: EntryDraft, after: EntryDraft): EntryChanges {
	const standard: StandardChange[] = []
	for (const key of ['title', 'username', 'password', 'url', 'notes'] as const) {
		if (before[key] !== after[key]) {
			standard.push(key)
		}
	}
	if (before.tags.length !== after.tags.length || before.tags.some((tag, index) => tag !== after.tags[index])) {
		standard.push('tags')
	}
	if ((before.expires?.getTime() ?? null) !== (after.expires?.getTime() ?? null)) {
		standard.push('expires')
	}
	const attachmentKey = (draft: EntryDraft) => draft.attachments.map((attachment) => `${attachment.name}:${attachmentSize(attachment)}`).join('\n')
	if (attachmentKey(before) !== attachmentKey(after)) {
		standard.push('attachments')
	}
	if (before.icon !== after.icon || before.customIcon !== after.customIcon) {
		standard.push('icon')
	}
	if (before.fgColor !== after.fgColor || before.bgColor !== after.bgColor) {
		standard.push('color')
	}
	if (before.excludeFromReports !== after.excludeFromReports) {
		standard.push('healthCheck')
	}

	const names = [...new Set([...before.customFields, ...after.customFields].map((field) => field.key))]
	const custom = names.filter((name) => {
		const old = before.customFields.find((field) => field.key === name)
		const current = after.customFields.find((field) => field.key === name)
		return old?.value !== current?.value || old?.protected !== current?.protected
	})
	return { standard, custom }
}

export function emptyDraft(defaultUser = ''): EntryDraft {
	return {
		title: '',
		username: defaultUser,
		password: '',
		url: '',
		notes: '',
		tags: [],
		expires: null,
		customFields: [],
		attachments: [],
		icon: 0,
		customIcon: null,
		fgColor: null,
		bgColor: null,
		excludeFromReports: false,
	}
}

export function draftsEqual(a: EntryDraft, b: EntryDraft): boolean {
	return a.title === b.title
		&& a.fgColor === b.fgColor
		&& a.bgColor === b.bgColor
		&& a.excludeFromReports === b.excludeFromReports
		&& a.username === b.username
		&& a.password === b.password
		&& a.url === b.url
		&& a.notes === b.notes
		&& a.icon === b.icon
		&& a.customIcon === b.customIcon
		&& a.tags.length === b.tags.length && a.tags.every((tag, i) => tag === b.tags[i])
		&& (a.expires?.getTime() ?? null) === (b.expires?.getTime() ?? null)
		&& a.customFields.length === b.customFields.length
		&& a.customFields.every((field, i) => {
			const other = b.customFields[i]!
			return field.key === other.key && field.value === other.value && field.protected === other.protected
		})
		&& a.attachments.length === b.attachments.length
		&& a.attachments.every((attachment, i) => {
			const other = b.attachments[i]!
			return attachment.name === other.name && sameBinary(attachment.value, other.value)
		})
}

function sameBinary(a: Attachment['value'], b: Attachment['value']): boolean {
	return a === b || ('hash' in a && 'hash' in b && a.hash === b.hash)
}

function protectionFor(db: Kdbx, key: string): boolean {
	const protection = db.meta.memoryProtection
	switch (key) {
		case StandardField.Title: return protection.title ?? false
		case StandardField.UserName: return protection.userName ?? false
		case StandardField.Password: return protection.password ?? true
		case StandardField.URL: return protection.url ?? false
		case StandardField.Notes: return protection.notes ?? false
		default: return false
	}
}

function makeField(value: string, isProtected: boolean): KdbxEntryField {
	return isProtected ? ProtectedValue.fromString(value) : value
}

function writeDraft(db: Kdbx, entry: KdbxEntry, draft: EntryDraft): void {
	const standard: [string, string][] = [
		[StandardField.Title, draft.title],
		[StandardField.UserName, draft.username],
		[StandardField.Password, draft.password],
		[StandardField.URL, draft.url],
		[StandardField.Notes, draft.notes],
	]
	for (const [key, value] of standard) {
		const current = entry.fields.get(key)
		const isProtected = current instanceof ProtectedValue || protectionFor(db, key)
		entry.fields.set(key, makeField(value, isProtected))
	}

	const keep = new Set(draft.customFields.map((field) => field.key))
	for (const key of [...entry.fields.keys()]) {
		if (!isStandardField(key) && !keep.has(key)) {
			entry.fields.delete(key)
		}
	}
	for (const field of draft.customFields) {
		if (field.key === '' || isStandardField(field.key)) {
			throw new Error(`Invalid custom field name "${field.key}"`)
		}
		entry.fields.set(field.key, makeField(field.value, field.protected))
	}

	for (const attachment of draft.attachments) {
		// The pool holds only what entries use (`saveDatabase` drops the rest): a new attachment
		// is not in it yet, and one from an earlier Kdbx instance that a sync replaced may be gone.
		if ('hash' in attachment.value && !db.binaries.getValueByHash(attachment.value.hash)) {
			db.binaries.addWithHash(attachment.value)
		}
	}
	entry.binaries = new Map(draft.attachments.map((attachment) => [attachment.name, attachment.value]))
	entry.icon = draft.icon
	entry.customIcon = draft.customIcon ? new KdbxUuid(draft.customIcon) : undefined
	entry.fgColor = draft.fgColor ?? undefined
	entry.bgColor = draft.bgColor ?? undefined

	// QualityCheck is written only when off (it raises the file to KDBX 4.1); the legacy
	// KnownBad flag goes once the entry is included again, so both clients agree.
	if (draft.excludeFromReports !== excludedFromReports(entry)) {
		entry.qualityCheck = draft.excludeFromReports ? false : undefined
		if (!draft.excludeFromReports) {
			entry.customData?.delete(KNOWN_BAD)
			// The exclusion was never saved in this version; left in history, it would still raise the file.
			if (!db.versionIsAtLeast(4, 1)) {
				for (const state of entry.history) {
					state.qualityCheck = undefined
				}
			}
		}
	}

	entry.tags = [...new Set(draft.tags.map((tag) => tag.trim()).filter(Boolean))]
	entry.times.expires = draft.expires !== null
	if (draft.expires !== null) {
		entry.times.expiryTime = draft.expires
	}
}

/**
 * Writes `draft` into `entry`, keeping the previous state in the entry's history
 * (trimmed to the database's history limits). Returns false if nothing changed.
 */
export function applyDraft(db: Kdbx, entry: KdbxEntry, draft: EntryDraft): boolean {
	if (draftsEqual(draftFromEntry(entry), draft)) {
		return false
	}
	entry.pushHistory()
	writeDraft(db, entry, draft)
	entry.times.update()
	db.cleanup({ historyRules: true })
	return true
}

export function createEntry(db: Kdbx, group: KdbxGroup, draft: EntryDraft): KdbxEntry {
	const entry = db.createEntry(group)
	writeDraft(db, entry, draft)
	return entry
}

/** A file without the setting has the recycle bin on, as in KeePass. */
export function recycleBinEnabled(db: Kdbx): boolean {
	return db.meta.recycleBinEnabled ?? true
}

export function recycleBin(db: Kdbx): KdbxGroup | undefined {
	return recycleBinEnabled(db) && db.meta.recycleBinUuid
		? db.getGroup(db.meta.recycleBinUuid)
		: undefined
}

/**
 * Creates the bin when the file has none yet. kdbxweb's `remove` deletes
 * permanently instead when the file names no bin.
 */
export function moveToRecycleBin(db: Kdbx, item: KdbxEntry | KdbxGroup): void {
	db.createRecycleBin()
	db.move(item, db.getGroup(db.meta.recycleBinUuid!))
}

export function isInRecycleBin(db: Kdbx, item: KdbxEntry | KdbxGroup): boolean {
	const bin = recycleBin(db)
	if (!bin) {
		return false
	}
	for (let group = item.parentGroup; group; group = group.parentGroup) {
		if (group === bin) {
			return true
		}
	}
	return false
}

/**
 * Moves the entry to the recycle bin, or deletes it permanently when it is
 * already there or the database has no recycle bin (KeePassXC behaviour).
 */
export function deleteEntry(db: Kdbx, entry: KdbxEntry): 'recycled' | 'deleted' {
	if (recycleBinEnabled(db) && !isInRecycleBin(db, entry)) {
		moveToRecycleBin(db, entry)
		return 'recycled'
	}
	db.move(entry, null)
	return 'deleted'
}

export function moveEntry(db: Kdbx, entry: KdbxEntry, group: KdbxGroup): void {
	db.move(entry, group)
}

/** Makes history state `index` current again; the replaced state goes to history first. */
export function restoreHistory(db: Kdbx, entry: KdbxEntry, index: number): void {
	const state = entry.history[index]
	if (!state) {
		throw new RangeError(`No history entry ${index}`)
	}
	entry.pushHistory()
	writeDraft(db, entry, draftFromEntry(state))
	entry.fgColor = state.fgColor
	entry.bgColor = state.bgColor
	entry.times.update()
	db.cleanup({ historyRules: true })
}

/**
 * Adds a file to the draft. It enters the database's binary pool only when the draft is
 * applied, deduplicated by the same hash kdbxweb uses, so a cancelled edit leaves nothing behind.
 */
export async function attachFile(draft: EntryDraft, name: string, data: Uint8Array): Promise<void> {
	const value = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
	const hash = ByteUtils.bytesToHex(await CryptoEngine.sha256(value))
	const attachments = draft.attachments.filter((attachment) => attachment.name !== name)
	draft.attachments = [...attachments, { name, value: { hash, value } }]
}

export function attachmentData(attachment: Attachment): Uint8Array {
	const value = 'hash' in attachment.value ? attachment.value.value : attachment.value
	return value instanceof ProtectedValue ? value.getBinary() : new Uint8Array(value)
}

/** The size without decrypting: `attachmentData` makes a plaintext copy of a protected attachment. */
export function attachmentSize(attachment: Attachment): number {
	return ('hash' in attachment.value ? attachment.value.value : attachment.value).byteLength
}

/**
 * Leaves the entry's modification time alone: the deletion travels as a tombstone in the
 * entry's merge state, and a newer time would make the saved copy of the entry look like
 * another version, which merging puts into the history.
 */
export function deleteHistory(entry: KdbxEntry, index: number): void {
	entry.removeHistory(index, 1)
}

export function isExpired(entry: KdbxEntry, now = new Date()): boolean {
	return Boolean(entry.times.expires && entry.times.expiryTime && entry.times.expiryTime <= now)
}

export function entryPath(entry: KdbxEntry | KdbxGroup): string[] {
	const path: string[] = []
	for (let group = entry.parentGroup; group; group = group.parentGroup) {
		path.unshift(group.name ?? '')
	}
	return path
}
