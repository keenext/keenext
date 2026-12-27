const OPENABLE_PROTOCOLS = new Set(['http:', 'https:', 'ftp:', 'ftps:', 'sftp:', 'ssh:', 'mailto:', 'tel:'])

/**
 * Returns a URL that is safe to use as a link target, or undefined.
 * Entry URLs come from the database file, which may have been shared by
 * someone else: `javascript:` and similar schemes would run in Nextcloud's
 * origin, and KeePass's `cmd://` cannot work in a browser. Values without a
 * scheme ("example.org/login") are treated as https, like KeePassXC does.
 */
export function openableUrl(value: string): string | undefined {
	const trimmed = value.trim()
	if (trimmed === '') {
		return undefined
	}
	const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
	try {
		const url = new URL(candidate)
		return OPENABLE_PROTOCOLS.has(url.protocol) ? url.href : undefined
	} catch {
		return undefined
	}
}

function webUrl(value: string): URL | undefined {
	const href = openableUrl(value)
	const url = href === undefined ? undefined : new URL(href)
	return url?.protocol === 'http:' || url?.protocol === 'https:' ? url : undefined
}

/** A whole URL taken from another entry's URL field (KeePass field code A). */
const URL_REFERENCE = /^\{REF:A@[^{}]+\}$/i

/**
 * The page a favicon lookup asks the server to fetch, from the entry's URL with placeholders
 * resolved (`resolved`) and as stored (`raw`). Only the site and path go to the server and the
 * website: user info, query and fragment are dropped, and the path as well when a placeholder
 * changed it, since a placeholder can stand for any field, the password included.
 * Undefined for anything but http(s), and when the host is not the stored one: a placeholder in
 * the user info (a password with `@` or `/`) or in the host would put entry data into the host
 * name. A URL that is one reference to another entry's URL gives that site.
 */
export function faviconAddress(resolved: string, raw = resolved): string | undefined {
	const url = webUrl(resolved)
	if (!url) {
		return undefined
	}
	if (URL_REFERENCE.test(raw.trim())) {
		return `${url.origin}/`
	}
	const stored = webUrl(raw)
	if (stored?.host !== url.host) {
		return undefined
	}
	return url.origin + (stored.pathname === url.pathname ? url.pathname : '/')
}
