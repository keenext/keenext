import type { Locator, Page } from '@playwright/test'

import { expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CONTAINER = process.env.NEXTCLOUD_CONTAINER ?? 'keepass-extension-nextcloud-1'
export const USER = 'admin'
export const PASSWORD = 'admin'
/** Folder the tests work in; emptied before each run by global-setup.ts. */
export const DIR = 'E2E'
const storageDir = `/var/www/html/data/${USER}/files/${DIR}`

export async function login(page: Page, user = USER, password = PASSWORD): Promise<void> {
	await page.goto('/login')
	await page.locator('#user').fill(user)
	await page.locator('#password').fill(password)
	await page.locator('button[type="submit"]').click()
	await page.waitForURL(/\/apps\//)
}

export function occ(...args: string[]): string {
	return execFileSync('docker', ['exec', '-u', 'www-data', CONTAINER, 'php', 'occ', ...args], { encoding: 'utf8' })
}

export function resetStorage(): void {
	execFileSync('docker', ['exec', '-u', 'www-data', CONTAINER, 'sh', '-c', `rm -rf "${storageDir}" && mkdir -p "${storageDir}"`])
	occ('files:scan', '--path', `/${USER}/files/${DIR}`)
}

/** Puts a fixture into the test folder under the given name; returns that name. */
export function seedDatabase(fixture: string, name: string): string {
	execFileSync('docker', ['exec', '-u', 'www-data', CONTAINER, 'cp', `/fixtures/${fixture}`, `${storageDir}/${name}`])
	occ('files:scan', '--path', `/${USER}/files/${DIR}`)
	return name
}

/** Writes `data` into the test folder under the given name; returns that name. */
export function seedBytes(name: string, data: Uint8Array): string {
	execFileSync('docker', ['exec', '-i', '-u', 'www-data', CONTAINER, 'sh', '-c', `cat > "${storageDir}/${name}"`], {
		input: data,
	})
	occ('files:scan', '--path', `/${USER}/files/${DIR}`)
	return name
}

/**
 * A fixture with Argon2 iterations raised in its header. The header's SHA-256 is
 * updated, the HMAC is not: loading gets as far as the key derivation, which then
 * runs (practically) forever.
 */
export function withArgon2Iterations(fixtureName: string, iterations: bigint): Buffer {
	const file = Buffer.from(readFileSync(new URL(`../fixtures/${fixtureName}`, import.meta.url)))
	// KDBX 4 header fields: 1-byte id, 4-byte size; 11 is KdfParameters, 0 ends the header.
	for (let pos = 12; ;) {
		const id = file[pos]
		const start = pos + 5
		const end = start + file.readUInt32LE(pos + 1)
		if (id === 11) {
			// VarDictionary: 2-byte version, then items of type, key length, key, value length, value
			for (let item = start + 2; file[item] !== 0;) {
				const keyLength = file.readInt32LE(item + 1)
				const key = file.toString('utf8', item + 5, item + 5 + keyLength)
				const valueStart = item + 5 + keyLength + 4
				if (key === 'I') {
					file.writeBigUInt64LE(iterations, valueStart)
				}
				item = valueStart + file.readInt32LE(item + 5 + keyLength)
			}
		}
		if (id === 0) {
			createHash('sha256').update(file.subarray(0, end)).digest().copy(file, end)
			return file
		}
		pos = end
	}
}

/** Copies a file out of the admin's storage to a temporary local path. */
export function fetchFromStorage(name: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'keenext-e2e-'))
	const path = join(dir, name)
	const data = execFileSync('docker', ['exec', '-u', 'www-data', CONTAINER, 'cat', `${storageDir}/${name}`])
	writeFileSync(path, data)
	return path
}

export function keepassxcShow(path: string, entry: string, attributes: string[]): string {
	return execFileSync('keepassxc-cli', ['show', '-q', '-s', ...attributes.flatMap((attribute) => ['-a', attribute]), path, entry], {
		input: 'test\n',
		encoding: 'utf8',
	})
}

/**
 * The row of a file in the open Files folder. Files renders only the rows in view,
 * so in a folder with many test files the list is filtered by the name first.
 */
export async function fileRow(page: Page, name: string): Promise<Locator> {
	const row = page.locator(`[data-cy-files-list-row-name="${name}"]`)
	await expect(page.locator('[data-cy-files-list-row-name]').first()).toBeVisible()
	if (await row.count() === 0) {
		await page.getByPlaceholder(/^Search here/).fill(name)
	}
	await expect(row).toBeVisible()
	return row
}

export async function openInFiles(page: Page, name: string): Promise<void> {
	await page.goto(`/apps/files/files?dir=/${DIR}`)
	const row = await fileRow(page, name)
	await row.locator('[data-cy-files-list-row-name-link]').click()
	await page.waitForURL(/\/apps\/keenext\//)
}

export async function unlock(page: Page, password = 'test'): Promise<void> {
	await page.getByLabel('Password', { exact: true }).fill(password)
	await page.getByRole('button', { name: 'Unlock', exact: true }).click()
}

/** Opens the database from Files and unlocks it with the password and a key file seeded into the storage. */
export async function unlockWithKeyFile(page: Page, name: string, keyFile = 'keepassxc-keyfile.keyx'): Promise<void> {
	await openInFiles(page, name)
	await page.getByRole('button', { name: 'Key file from Nextcloud' }).click()
	const picker = page.getByRole('dialog', { name: 'Choose key file' })
	await picker.getByText(keyFile).click()
	await picker.getByRole('button', { name: 'Use as key file' }).click()
	await unlock(page)
}

/**
 * Edits a database in the admin's storage with keepassxc-cli, the way a
 * desktop client syncing the file would; the file gets a new ETag.
 */
export function editElsewhere(name: string, edit: (localPath: string) => void): void {
	const local = fetchFromStorage(name)
	edit(local)
	seedBytes(name, readFileSync(local))
}

export function keepassxcAdd(path: string, entry: string, username: string): void {
	execFileSync('keepassxc-cli', ['add', '-q', '-u', username, path, entry], { input: 'test\n' })
}

export function keepassxcList(path: string, group: string, auth: { keyFile?: string, password?: string } = { password: 'test' }): string {
	const args = ['ls', '-q']
	if (auth.keyFile) {
		args.push('-k', auth.keyFile)
	}
	if (auth.password === undefined) {
		args.push('--no-password')
	}
	return execFileSync('keepassxc-cli', [...args, path, group], { input: auth.password !== undefined ? `${auth.password}\n` : '', encoding: 'utf8' })
}

export function storageHas(name: string): boolean {
	try {
		execFileSync('docker', ['exec', '-u', 'www-data', CONTAINER, 'test', '-f', `${storageDir}/${name}`])
		return true
	} catch {
		return false
	}
}

/** For expect.poll, which stops at the first exception: failures become a value that does not match. */
export function attempt(read: () => string): string {
	try {
		return read()
	} catch (error) {
		return `(failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)})`
	}
}

export function keepassxcExport(path: string): string {
	return execFileSync('keepassxc-cli', ['export', '-q', '-f', 'xml', path], { input: 'test\n', encoding: 'utf8' })
}

/** Opens the action menu of a navigation item (database or group) by its name. */
export async function navigationActions(page: Page, name: string): Promise<void> {
	const item = page.locator('.app-navigation-entry').filter({ has: page.getByRole('link', { name, exact: true }) })
	await item.hover()
	await item.getByRole('button', { name: 'Actions' }).click()
}

/** Creates the user (English UI) unless an earlier run did. */
export function ensureUser(user: string, password: string): void {
	try {
		execFileSync('docker', ['exec', '-u', 'www-data', '-e', `OC_PASS=${password}`, CONTAINER, 'php', 'occ', 'user:add', '--password-from-env', user], { stdio: 'pipe' })
		occ('user:setting', user, 'core', 'lang', 'en')
	} catch {
		// Exists from an earlier run.
	}
}

/** Creates the group with these members; existing ones are kept. */
export function ensureGroup(group: string, members: readonly (readonly [user: string, password: string])[]): void {
	try {
		occ('group:add', group)
	} catch {
		// Exists from an earlier run.
	}
	for (const [user, password] of members) {
		ensureUser(user, password)
		occ('group:adduser', group, user)
	}
}

export const SHARE_USER = 0
export const SHARE_GROUP = 1
export const READ_ONLY = 1
/** Read and update; a shared file cannot be created or deleted through the share. */
export const READ_WRITE = 3

/** The admin shares a file of the test folder. */
export function share(name: string, shareType: number, shareWith: string, permissions: number): void {
	const base = process.env.NEXTCLOUD_URL ?? 'http://localhost:8091'
	execFileSync('curl', ['-sf', '-u', `${USER}:${PASSWORD}`, '-H', 'OCS-APIRequest: true', '-X', 'POST', `${base}/ocs/v2.php/apps/files_sharing/api/v1/shares`, '-d', `path=/${DIR}/${name}`, '-d', `shareType=${shareType}`, '-d', `shareWith=${shareWith}`, '-d', `permissions=${permissions}`])
}

/** A second user that the admin shares a file with, read-only. */
export function shareReadOnly(name: string, recipient: string, password: string): void {
	ensureUser(recipient, password)
	share(name, SHARE_USER, recipient, READ_ONLY)
}

/** Opens a file shared into the user's root folder from the Files app. */
export async function openShared(page: Page, name: string): Promise<void> {
	await page.goto('/apps/files/files?dir=/')
	const row = await fileRow(page, name)
	await row.locator('[data-cy-files-list-row-name-link]').click()
	await page.waitForURL(/\/apps\/keenext\//)
}

/**
 * Sets an admin setting through the endpoint the settings page uses. `occ` would
 * write past the web server's APCu copy of the app config, which then stays stale.
 */
export function adminSetting(key: string, allowed: boolean): void {
	const base = process.env.NEXTCLOUD_URL ?? 'http://localhost:8091'
	execFileSync('curl', ['-sf', '-u', `${USER}:${PASSWORD}`, '-H', 'OCS-APIRequest: true', '-X', 'POST', `${base}/ocs/v2.php/settings/api/declarative/value`, '-d', 'app=keenext', '-d', 'formId=keenext-admin', '-d', `fieldId=${key}`, '-d', `value=${allowed ? 1 : 0}`])
}

export function keepassxcTotp(path: string, entry: string): string {
	return execFileSync('keepassxc-cli', ['show', '-q', '--totp', path, entry], { input: 'test\n', encoding: 'utf8' }).trim()
}
