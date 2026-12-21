import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { adminSetting, attempt, DIR, fetchFromStorage, keepassxcList, login, navigationActions, occ, openInFiles, PASSWORD, seedDatabase, storageHas, unlock, unlockWithKeyFile, USER } from './helpers.ts'

test.beforeEach(async ({ page }) => {
	await login(page)
})

test.afterEach(() => {
	adminSetting('externalRequests', true)
	adminSetting('nextcloudKeyFiles', true)
	occ('app:enable', 'files_versions')
})

/**
 * occ prints a boolean app config value as 0 or 1. Until the form first saves a key, it is
 * unset (allowed) and occ would fail without a default, which ends the poll at once.
 */
function stored(key: string): boolean {
	return occ('config:app:get', 'keenext', key, '--default-value=1').trim() === '1'
}

test('the admin form in the security settings stores both switches', async ({ page }) => {
	await page.goto('/settings/admin/security')
	const externalRequests = page.getByText('Allow the breach check and favicon downloads')
	await expect(externalRequests).toBeVisible()

	await externalRequests.click()
	await expect.poll(() => stored('externalRequests')).toBe(false)
	await page.getByText('Allow key files stored in Nextcloud').click()
	await expect.poll(() => stored('nextcloudKeyFiles')).toBe(false)

	await externalRequests.click()
	await expect.poll(() => stored('externalRequests')).toBe(true)
})

test('without requests to other servers there is no breach check and no favicon download', async ({ page, request }) => {
	adminSetting('externalRequests', false)
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-offline-${Date.now()}.kdbx`)
	const response = await page.goto('/apps/keenext/')
	expect(response?.headers()['content-security-policy']).not.toContain('pwnedpasswords')

	await openInFiles(page, name)
	await unlock(page)
	await page.getByRole('link', { name: 'Internet', exact: true }).click()
	await page.locator('.entry-list').getByText('GitHub', { exact: true }).click()
	await page.getByRole('button', { name: 'More actions' }).click()
	await expect(page.getByRole('menuitem', { name: 'Clone entry' })).toBeVisible()
	await expect(page.getByRole('menuitem', { name: 'Download favicon' })).toHaveCount(0)
	await page.keyboard.press('Escape')
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await expect(page.getByLabel('URL', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Download favicon' })).toHaveCount(0)
	await page.getByRole('button', { name: 'Cancel', exact: true }).click()

	await navigationActions(page, name)
	await page.getByRole('menuitem', { name: 'Health check' }).click()
	const report = page.getByRole('dialog', { name: 'Database health check' })
	await expect(report.getByRole('heading', { name: /Weak passwords/ })).toBeVisible()
	await expect(report.getByRole('button', { name: /Have I Been Pwned/ })).toHaveCount(0)

	const favicon = await request.get('/ocs/v2.php/apps/keenext/api/v1/favicon?url=https%3A%2F%2Fexample.org', {
		headers: { 'OCS-APIRequest': 'true', Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}` },
	})
	expect(favicon.status()).toBe(403)
})

test('without key files from Nextcloud only the device remains, and a remembered one is not offered', async ({ page }) => {
	const name = seedDatabase('keepassxc-password-keyfile.kdbx', `e2e-nokeyfile-${Date.now()}.kdbx`)
	seedDatabase('keepassxc-keyfile.keyx', 'keepassxc-keyfile.keyx')
	await unlockWithKeyFile(page, name)
	await expect(page.getByText('Keyfile entry')).toBeVisible({ timeout: 20_000 })

	adminSetting('nextcloudKeyFiles', false)
	await page.goto('/apps/keenext/')
	await expect(page.locator('.start__recent')).not.toContainText('key file:')
	await page.locator('.start__recent').getByRole('link', { name: new RegExp(name) }).click()

	await expect(page.getByRole('button', { name: 'Key file from this device' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Key file from Nextcloud' })).toHaveCount(0)
	await expect(page.getByText('Your administrator does not allow key files stored in Nextcloud.')).toBeVisible()
	await expect(page.locator('.key-file__name')).toHaveCount(0)
})

test('warns about a key file next to the database', async ({ page }) => {
	const name = seedDatabase('keepassxc-password-keyfile.kdbx', `e2e-beside-${Date.now()}.kdbx`)
	seedDatabase('keepassxc-keyfile.keyx', 'keepassxc-keyfile.keyx')
	await openInFiles(page, name)
	await page.getByRole('button', { name: 'Key file from Nextcloud' }).click()
	const picker = page.getByRole('dialog', { name: 'Choose key file' })
	await picker.getByText('keepassxc-keyfile.keyx').click()
	await picker.getByRole('button', { name: 'Use as key file' }).click()

	await expect(page.getByText('This key file lies in the same folder as the database')).toBeVisible()
})

test('creates a key file that is only downloaded and opens the new database alone', async ({ page }) => {
	const name = `e2e-created-key-${Date.now()}`
	await page.goto(`/apps/files/files?dir=/${DIR}`)
	await page.getByRole('button', { name: 'New', exact: true }).click()
	await page.getByRole('menuitem', { name: 'New KeePass database' }).click()
	await page.waitForURL(/\/apps\/keenext\//)

	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('File name').fill(name)
	const download = page.waitForEvent('download')
	await dialog.getByRole('button', { name: 'Create key file' }).click()
	const keyFile = await download
	expect(keyFile.suggestedFilename()).toMatch(new RegExp(`^${name} \\d{4}-\\d{2}-\\d{2} \\d{2}-\\d{2}-\\d{2}\\.keyx$`))
	await expect(dialog.getByText('was downloaded to this device')).toBeVisible()
	await expect(dialog.getByText('from this device')).toBeVisible()

	await dialog.getByRole('button', { name: 'Create', exact: true }).click()
	await expect(dialog).toBeHidden({ timeout: 30_000 })

	const keyPath = await keyFile.path()
	expect(readFileSync(keyPath, 'utf8')).toContain('<Version>2.0</Version>')
	await expect.poll(() => attempt(() => keepassxcList(fetchFromStorage(`${name}.kdbx`), '/', { keyFile: keyPath })), { timeout: 20_000 })
		.toContain('Recycle Bin')
	expect(storageHas(`${name}.kdbx`)).toBe(true)
	expect(storageHas(`${name}.keyx`)).toBe(false)
})

test('warns when Nextcloud keeps no file versions', async ({ page }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-noversions-${Date.now()}.kdbx`)
	occ('app:disable', 'files_versions')

	await openInFiles(page, name)
	await expect(page.getByText('Nextcloud keeps no earlier versions of your files here')).toBeVisible()
})
