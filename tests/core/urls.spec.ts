import { describe, expect, it } from 'vitest'
import { faviconAddress, openableUrl } from '@/core/urls'

describe('openableUrl', () => {
	it('keeps web and mail links', () => {
		expect(openableUrl('https://example.org/login')).toBe('https://example.org/login')
		expect(openableUrl('mailto:jan@example.org')).toBe('mailto:jan@example.org')
	})

	it('adds https to bare hosts', () => {
		expect(openableUrl('example.org/login')).toBe('https://example.org/login')
		expect(openableUrl('  example.org ')).toBe('https://example.org/')
	})

	it('rejects scripts and local commands', () => {
		expect(openableUrl('javascript:alert(1)')).toBeUndefined()
		expect(openableUrl(' JavaScript:alert(1)')).toBeUndefined()
		expect(openableUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined()
		expect(openableUrl('vbscript:msgbox')).toBeUndefined()
		expect(openableUrl('cmd://notepad.exe')).toBeUndefined()
		expect(openableUrl('file:///etc/passwd')).toBeUndefined()
	})

	it('ignores empty and unparsable values', () => {
		expect(openableUrl('')).toBeUndefined()
		expect(openableUrl('http://')).toBeUndefined()
	})
})

describe('faviconAddress', () => {
	it('keeps site and path, drops user info, query and fragment', () => {
		expect(faviconAddress('https://jan:secret@example.org:8443/app/login?user=jan#top')).toBe('https://example.org:8443/app/login')
		expect(faviconAddress('example.org')).toBe('https://example.org/')
	})

	it('drops a path that placeholders filled in', () => {
		expect(faviconAddress('https://example.org/jan/hunter2', 'https://example.org/{USERNAME}/{PASSWORD}')).toBe('https://example.org/')
		expect(faviconAddress('https://example.org/login?p=hunter2', 'https://example.org/login?p={PASSWORD}')).toBe('https://example.org/login')
		expect(faviconAddress('https://example.org/login', '{REF:A@I:0123456789ABCDEF0123456789ABCDEF}')).toBe('https://example.org/')
	})

	it('looks nothing up when a placeholder changes the host name', () => {
		const raw = 'https://{USERNAME}:{PASSWORD}@example.org/login'
		expect(faviconAddress('https://jan:secret@example.org/login', raw)).toBe('https://example.org/login')
		expect(faviconAddress('https://jan:k@pQ/z9@example.org/login', raw)).toBeUndefined()
		expect(faviconAddress('https://svc/backup@example.org/', 'https://{USERNAME}@example.org/')).toBeUndefined()
		expect(faviconAddress('https://jan.example.org/', 'https://{USERNAME}.example.org/')).toBeUndefined()
		expect(faviconAddress('https://example.org:8443/', 'https://example.org:{S:Port}/')).toBeUndefined()
	})

	it('takes only a reference to a URL as the whole address', () => {
		expect(faviconAddress('https://hunter2/', '{REF:P@I:0123456789ABCDEF0123456789ABCDEF}')).toBeUndefined()
		expect(faviconAddress('https://jan/', '{USERNAME}')).toBeUndefined()
	})

	it('refuses other schemes', () => {
		expect(faviconAddress('ftp://example.org/')).toBeUndefined()
		expect(faviconAddress('cmd://putty.exe')).toBeUndefined()
		expect(faviconAddress('')).toBeUndefined()
	})
})
