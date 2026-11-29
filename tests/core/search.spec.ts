import { ProtectedValue } from 'kdbxweb'
import { describe, expect, it } from 'vitest'
import { entryByTitle, newDatabase, openRichFixture } from '../helpers/databases.ts'
import { getField } from '@/core/entries'
import { resolvedField, resolvePlaceholders } from '@/core/placeholders'
import { parseQuery, searchEntries } from '@/core/search'

async function titles(query: string) {
	const db = await openRichFixture()
	return searchEntries(db, query).map((entry) => getField(entry, 'Title')).sort()
}

describe('parseQuery', () => {
	it('understands modifiers, fields and quotes', () => {
		expect(parseQuery('-user:"jan doe" +url:x tag:work foo:bar')).toEqual([
			{ field: 'username', value: 'jan doe', exclude: true, exact: false, regex: false },
			{ field: 'url', value: 'x', exclude: false, exact: true, regex: false },
			{ field: 'tag', value: 'work', exclude: false, exact: false, regex: false },
			{ field: 'default', value: 'foo:bar', exclude: false, exact: false, regex: false },
		])
	})

	it('reads attribute names, quoted ones too, and the regex modifier', () => {
		expect(parseQuery('_PIN2:1234 _KP2A_URL_1:example _"Security Question":blue *t:\\d+ snake_case')).toEqual([
			{ field: 'custom', attribute: 'PIN2', value: '1234', exclude: false, exact: false, regex: false },
			{ field: 'custom', attribute: 'KP2A_URL_1', value: 'example', exclude: false, exact: false, regex: false },
			{ field: 'custom', attribute: 'Security Question', value: 'blue', exclude: false, exact: false, regex: false },
			{ field: 'title', value: '\\d+', exclude: false, exact: false, regex: true },
			{ field: 'default', value: 'snake_case', exclude: false, exact: false, regex: false },
		])
	})
})

describe('searchEntries', () => {
	it('matches default fields case-insensitively', async () => {
		expect(await titles('github')).toEqual(['GitHub', 'GitHub API (reference)'])
	})

	it('combines terms with AND and supports exclusion', async () => {
		expect(await titles('github -api')).toEqual(['GitHub'])
	})

	it('searches specific fields', async () => {
		expect(await titles('u:12345678')).toEqual(['Hausbank'])
		expect(await titles('tag:work')).toEqual(['GitHub'])
		expect(await titles('attr:IBAN')).toEqual(['Hausbank'])
		expect(await titles('attach:notes')).toEqual(['GitHub'])
		expect(await titles('g:banking')).toEqual(['Alte Karte (abgelaufen)', 'Hausbank'])
		expect(await titles('pw:1234')).toEqual(['Hausbank'])
	})

	it('supports exact and wildcard matches', async () => {
		expect(await titles('+t:github')).toEqual(['GitHub'])
		expect(await titles('t:g*api*')).toEqual(['GitHub API (reference)'])
		expect(await titles('+t:git*b')).toEqual(['GitHub'])
		expect(await titles('+t:g*ub*')).toEqual(['GitHub', 'GitHub API (reference)'])
		expect(await titles('+t:gith*thub')).toEqual([])
		expect(await titles('t:api*git')).toEqual([])
	})

	it('matches wildcards on huge fields in linear time', () => {
		const db = newDatabase()
		const entry = db.createEntry(db.getDefaultGroup())
		entry.fields.set('Notes', 'a'.repeat(200_000))
		const start = performance.now()
		expect(searchEntries(db, 'a*a*a*b')).toEqual([])
		expect(searchEntries(db, '+n:a*a*b')).toEqual([])
		expect(searchEntries(db, 'a*a*a')).toEqual([entry])
		expect(performance.now() - start).toBeLessThan(1000)
	})

	it('finds expired entries', async () => {
		expect(await titles('is:expired')).toEqual(['Alte Karte (abgelaufen)'])
	})

	it('searches one additional attribute by name, case-insensitively', async () => {
		expect(await titles('_iban:DE')).toEqual(['Hausbank'])
		expect(await titles('_"IBAN":DE')).toEqual(['Hausbank'])
		expect(await titles('_Missing:DE')).toEqual([])
	})

	it('matches regular expressions, and nothing for an invalid one', async () => {
		expect(await titles('*t:^git.*\\(reference\\)$')).toEqual(['GitHub API (reference)'])
		expect(await titles('*t:(')).toEqual([])
		expect(await titles('-*t:^git')).not.toContain('GitHub')
	})

	it('filters by what entries have and are', async () => {
		expect(await titles('has:totp')).toEqual(['GitHub'])
		expect(await titles('has:attachments')).toEqual(['GitHub'])
		expect(await titles('has:tag')).toContain('GitHub')
		expect(await titles('has:passkey')).toEqual([])
		expect(await titles('has:unknown')).toEqual([])
		// Members every object inherits are no flags and no fields.
		for (const query of ['is:constructor', 'is:__proto__', 'has:constructor', 'has:__proto__', 'is:toString']) {
			expect(await titles(query)).toEqual([])
		}
		expect(parseQuery('constructor:git')).toMatchObject([{ field: 'default', value: 'constructor:git' }])
		expect(await titles('constructor:git')).toEqual([])
		const db = newDatabase()
		const weak = db.createEntry(db.getDefaultGroup())
		weak.fields.set('Password', ProtectedValue.fromString('1234'))
		const strong = db.createEntry(db.getDefaultGroup())
		strong.fields.set('Password', ProtectedValue.fromString('correct horse battery staple 9!'))
		const excluded = db.createEntry(db.getDefaultGroup())
		excluded.fields.set('Password', ProtectedValue.fromString('1234'))
		excluded.qualityCheck = false
		expect(searchEntries(db, 'is:weak')).toEqual([weak])
		const soon = db.createEntry(db.getDefaultGroup())
		soon.times.expires = true
		soon.times.expiryTime = new Date(Date.now() + 86_400_000)
		expect(searchEntries(db, 'is:expiring')).toEqual([soon])
	})

	it('skips the recycle bin', async () => {
		const db = await openRichFixture()
		const entry = entryByTitle(db, 'Hausbank')
		db.remove(entry)
		expect(searchEntries(db, 'hausbank')).toEqual([])
	})
})

describe('placeholders', () => {
	it('resolves field references by UUID', async () => {
		const db = await openRichFixture()
		const reference = entryByTitle(db, 'GitHub API (reference)')
		expect(resolvedField(db, reference, 'UserName')).toBe('jan@example.org')
		expect(resolvedField(db, reference, 'Password')).toBe('gh-secret-2')
	})

	it('resolves same-entry placeholders and leaves unknown ones', async () => {
		const db = await openRichFixture()
		const entry = entryByTitle(db, 'Hausbank')
		expect(resolvePlaceholders(db, entry, '{USERNAME}/{S:IBAN}/{UNKNOWN}')).toBe('12345678/DE00 1234 5678 9000 0000 00/{UNKNOWN}')
	})

	it('stops on reference cycles', async () => {
		const db = await openRichFixture()
		const entry = entryByTitle(db, 'Hausbank')
		entry.fields.set('Notes', '{NOTES}')
		expect(resolvedField(db, entry, 'Notes')).toBe('{NOTES}')
	})

	it('gives up on a field that names itself many times instead of freezing', async () => {
		const db = await openRichFixture()
		const entry = entryByTitle(db, 'Hausbank')
		entry.fields.set('UserName', '{USERNAME}'.repeat(10))
		const started = performance.now()
		const resolved = resolvedField(db, entry, 'UserName')
		expect(performance.now() - started).toBeLessThan(1000)
		expect(resolved).toMatch(/^(\{USERNAME\})+$/)
		expect(resolved.length).toBeLessThan(20_000)
	})
})
