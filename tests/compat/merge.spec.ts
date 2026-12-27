import type { Kdbx, KdbxEntry, KdbxGroup } from 'kdbxweb'

import * as fc from 'fast-check'
import { ProtectedValue } from 'kdbxweb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newDatabase } from '../helpers/databases.ts'
import { hasKeepassxc, keepassxc, writeTemp } from '../helpers/keepassxc.ts'
import { createCredentials, openDatabase, saveDatabase } from '@/core/database'
import { applyDraft, createEntry, deleteEntry, deleteHistory, draftFromEntry, emptyDraft, moveEntry } from '@/core/entries'
import { createGroup, deleteGroup, draftFromGroup, moveGroup, updateGroup } from '@/core/groups'

// Two copies of one database edited at random through the app's own functions, merged and
// saved: KeePassXC has to open the result and see what this app sees. The merge itself is
// tested more thoroughly, without KeePassXC, in @keenext/kdbxweb's kdbx.merge-properties.spec.ts.
const numRuns = Number(process.env.KEENEXT_PROPERTY_RUNS) || 25
const password = 'test'
const t0 = new Date(2024, 0, 1).getTime()

const text = fc.oneof(
	fc.string({ unit: 'grapheme', maxLength: 8 }),
	fc.constantFrom('a & b', '<tag>', 'line\r\nbreak', ' padded ', '"quoted"', 'Grüße ✓'),
)

type Op =
	| { kind: 'addEntry' | 'addGroup' | 'renameGroup', at: number, text: string }
	| { kind: 'edit', at: number, field: 'title' | 'username' | 'password' | 'notes', text: string }
	| { kind: 'moveEntry' | 'moveGroup', at: number, to: number }
	| { kind: 'deleteEntry' | 'deleteGroup', at: number }
	| { kind: 'deleteHistory', at: number, index: number }

const op: fc.Arbitrary<Op> = fc.oneof(
	fc.record({ kind: fc.constantFrom('addEntry' as const, 'addGroup' as const, 'renameGroup' as const), at: fc.nat(), text }),
	fc.record({ kind: fc.constant('edit' as const), at: fc.nat(), field: fc.constantFrom('title' as const, 'username' as const, 'password' as const, 'notes' as const), text }),
	fc.record({ kind: fc.constantFrom('moveEntry' as const, 'moveGroup' as const), at: fc.nat(), to: fc.nat() }),
	fc.record({ kind: fc.constantFrom('deleteEntry' as const, 'deleteGroup' as const), at: fc.nat() }),
	fc.record({ kind: fc.constant('deleteHistory' as const), at: fc.nat(), index: fc.nat() }),
)

function pick<T>(items: T[], index: number): T | undefined {
	return items.length ? items[index % items.length] : undefined
}

function apply(db: Kdbx, step: Op): void {
	const root = db.getDefaultGroup()
	const groups = [...root.allGroups()]
	const entries = [...root.allEntries()]
	const group = pick(groups, step.at)!
	const entry = pick(entries, step.at)
	switch (step.kind) {
		case 'addEntry':
			createEntry(db, group, { ...emptyDraft(), title: step.text, password: step.text })
			break
		case 'addGroup':
			createGroup(db, group, step.text)
			break
		case 'renameGroup':
			if (group !== root) {
				updateGroup(group, { ...draftFromGroup(group), name: step.text })
			}
			break
		case 'edit':
			if (entry) {
				applyDraft(db, entry, { ...draftFromEntry(entry), [step.field]: step.text })
			}
			break
		case 'moveEntry':
			if (entry) {
				moveEntry(db, entry, pick(groups, step.to)!)
			}
			break
		case 'moveGroup':
			if (group !== root) {
				try {
					moveGroup(db, group, pick(groups, step.to)!)
				} catch {
					// into itself
				}
			}
			break
		case 'deleteEntry':
			if (entry) {
				deleteEntry(db, entry)
			}
			break
		case 'deleteGroup':
			try {
				deleteGroup(db, group)
			} catch {
				// the root or the recycle bin
			}
			break
		case 'deleteHistory':
			if (entry?.history.length) {
				deleteHistory(entry, step.index % entry.history.length)
			}
			break
	}
}

/**
 * Line ends as LF: reading KeePassXC's XML export turns its CR LF into LF. That CR LF
 * survives is checked with `keepassxc-cli show` in keepassxc.spec.ts.
 */
function fieldText(value: unknown): string {
	return (value instanceof ProtectedValue ? value.getText() : String(value ?? '')).replace(/\r\n?/g, '\n')
}

/** Groups and entries by id, with their parent, name or fields, and number of history states */
function ours(db: Kdbx): string[] {
	const lines: string[] = []
	const entryLine = (entry: KdbxEntry, parent: string) => {
		const fields = ['Title', 'UserName', 'Password', 'Notes'].map((key) => JSON.stringify(fieldText(entry.fields.get(key))))
		return `E ${entry.uuid.id} in ${parent}: ${fields.join(' ')} history ${entry.history.length}`
	}
	const visit = (group: KdbxGroup, parent: string) => {
		lines.push(`G ${group.uuid.id} in ${parent}: ${fieldText(group.name)}`)
		for (const entry of group.entries) {
			lines.push(entryLine(entry, group.uuid.id))
		}
		group.groups.forEach((child) => visit(child, group.uuid.id))
	}
	visit(db.getDefaultGroup(), '-')
	return lines.sort()
}

/** The same from KeePassXC's XML export of the saved file */
function theirs(path: string): string[] {
	const xml = new DOMParser().parseFromString(keepassxc('export', path, { password }, ['-f', 'xml']), 'text/xml')
	const lines: string[] = []
	const child = (node: Element, name: string) => [...node.childNodes].find((n): n is Element => (n as Element).tagName === name)
	const value = (entry: Element, key: string) => {
		const string = [...entry.childNodes].find((n) => (n as Element).tagName === 'String' && child(n as Element, 'Key')?.textContent === key)
		return child(string as Element, 'Value')?.textContent ?? ''
	}
	const visit = (group: Element, parent: string) => {
		const id = child(group, 'UUID')!.textContent!
		lines.push(`G ${id} in ${parent}: ${child(group, 'Name')?.textContent ?? ''}`)
		for (const node of group.childNodes) {
			const element = node as Element
			if (element.tagName === 'Entry') {
				const fields = ['Title', 'UserName', 'Password', 'Notes'].map((key) => JSON.stringify(value(element, key)))
				const history = child(element, 'History')
				const states = history ? [...history.childNodes].filter((n) => (n as Element).tagName === 'Entry').length : 0
				lines.push(`E ${child(element, 'UUID')!.textContent} in ${id}: ${fields.join(' ')} history ${states}`)
			} else if (element.tagName === 'Group') {
				visit(element, id)
			}
		}
	}
	visit(child(child(xml.documentElement, 'Root')!, 'Group')!, '-')
	return lines.sort()
}

describe.runIf(hasKeepassxc)('merged databases, read by KeePassXC', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(t0)
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('open in KeePassXC with the groups, entries and history this app has', async () => {
		const base = newDatabase('Merge')
		const internet = createGroup(base, base.getDefaultGroup(), 'Internet')
		for (const title of ['Mail', 'Bank']) {
			createEntry(base, internet, { ...emptyDraft(), title, username: 'me', password: 'secret' })
		}
		createEntry(base, base.getDefaultGroup(), { ...emptyDraft(), title: 'Router', password: 'admin' })
		const saved = await saveDatabase(base)
		const credentials = createCredentials({ password })

		await fc.assert(
			fc.asyncProperty(fc.array(op, { maxLength: 12 }), fc.array(op, { maxLength: 12 }), async (opsA, opsB) => {
				const a = await openDatabase(saved, credentials)
				const b = await openDatabase(saved, credentials)
				// Different seconds on the two sides, as two people editing at different times.
				opsA.forEach((step, i) => {
					vi.setSystemTime(t0 + (2 * i + 1) * 1000)
					apply(a, step)
				})
				opsB.forEach((step, i) => {
					vi.setSystemTime(t0 + (2 * i + 2) * 1000)
					apply(b, step)
				})

				a.merge(await openDatabase(await saveDatabase(b), credentials))
				const path = writeTemp('merged.kdbx', await saveDatabase(a))

				expect(theirs(path)).toEqual(ours(a))
			}),
			{ numRuns },
		)
	}, 300_000)
})
