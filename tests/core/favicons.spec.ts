import { describe, expect, it } from 'vitest'
import { newDatabase } from '../helpers/databases.ts'
import { fitSize, iconFor, storeIcon } from '@/core/favicons'

describe('fitSize', () => {
	it('shrinks large images to the limit and keeps the aspect ratio', () => {
		expect(fitSize(512, 256)).toEqual({ width: 128, height: 64 })
	})

	it('does not enlarge small images', () => {
		expect(fitSize(16, 16)).toEqual({ width: 16, height: 16 })
	})
})

describe('iconFor / storeIcon', () => {
	it('reuses an identical icon instead of storing a second copy', () => {
		const db = newDatabase()
		const first = iconFor(db, new Uint8Array([1, 2, 3]))
		storeIcon(db, first)

		const again = iconFor(db, new Uint8Array([1, 2, 3]))
		const other = iconFor(db, new Uint8Array([4, 5]))

		expect(again.id).toBe(first.id)
		expect(other.id).not.toBe(first.id)
		storeIcon(db, again)
		expect(db.meta.customIcons.size).toBe(1)
	})

	it.each([[3, 1], [4, 0]])('keeps KDBX %i.%i: the icon gets no time', (major, minor) => {
		const db = newDatabase()
		db.setVersion(major as 3 | 4)
		db.header.versionMinor = minor
		storeIcon(db, iconFor(db, new Uint8Array([1, 2, 3])))

		expect(db.versionForSave()).toEqual({ major, minor })
	})

	it('dates the icon in KDBX 4.1', () => {
		const db = newDatabase()
		db.header.versionMinor = 1
		const icon = iconFor(db, new Uint8Array([1, 2, 3]))
		storeIcon(db, icon)

		expect(db.meta.customIcons.get(icon.id)?.lastModified).toBeInstanceOf(Date)
	})
})
