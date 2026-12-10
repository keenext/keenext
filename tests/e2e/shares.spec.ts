import type { Browser, Page } from '@playwright/test'

import { expect, test } from '@playwright/test'
import { attempt, ensureGroup, fetchFromStorage, keepassxcShow, login, openShared, READ_ONLY, READ_WRITE, seedDatabase, share, SHARE_GROUP, shareReadOnly, unlock } from './helpers.ts'

const GROUP = 'e2e-club'
const ALICE = ['alice', 'alice-password-123'] as const
const BOB = ['bob', 'bob-password-123'] as const

test.beforeAll(() => {
	ensureGroup(GROUP, [ALICE, BOB])
})

/** Each member in a browser context of their own, as on two computers. */
async function signedIn(browser: Browser, [user, password]: readonly [string, string]): Promise<Page> {
	const page = await (await browser.newContext()).newPage()
	await login(page, user, password)
	return page
}

async function changeUsername(page: Page, group: string, entry: string, username: string): Promise<void> {
	await page.getByRole('link', { name: group }).click()
	await page.locator('.entry-list').getByText(entry, { exact: true }).click()
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await page.getByLabel('Username', { exact: true }).fill(username)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
}

test('opens a database shared read-only without offering edits', async ({ page }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-shared-${Date.now()}.kdbx`)
	shareReadOnly(name, 'reader', 'reader-password-123')

	await login(page, 'reader', 'reader-password-123')
	await openShared(page, name)

	await expect(page.getByText('You can only read this database')).toBeVisible()
	await unlock(page)
	await page.getByRole('link', { name: 'Internet' }).click()
	await page.locator('.entry-list').getByText('GitHub', { exact: true }).click()

	await expect(page.locator('.entry-details').getByText('jan@example.org')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'New entry' })).toBeDisabled()
	await page.keyboard.press('Control+n')
	await expect(page.getByRole('heading', { name: 'New entry' })).toHaveCount(0)
})

test('keeps the changes of two group members who edit at the same time', async ({ browser }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-group-${Date.now()}.kdbx`)
	share(name, SHARE_GROUP, GROUP, READ_WRITE)
	const alice = await signedIn(browser, ALICE)
	const bob = await signedIn(browser, BOB)
	for (const page of [alice, bob]) {
		await openShared(page, name)
		await unlock(page)
	}

	// Both opened the same version; whoever saves second has to merge.
	await changeUsername(alice, 'Internet', 'GitHub', 'alice@example.org')
	await changeUsername(bob, 'Banking', 'Hausbank', 'bob-account')

	await expect.poll(() => attempt(() => {
		const stored = fetchFromStorage(name)
		return keepassxcShow(stored, '/Internet/GitHub', ['UserName']) + keepassxcShow(stored, '/Banking/Hausbank', ['UserName'])
	}), { timeout: 30_000 }).toBe('alice@example.org\nbob-account\n')

	// Alice gets Bob's change when she comes back to the tab.
	await alice.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	await alice.getByRole('link', { name: 'Banking' }).click()
	await alice.locator('.entry-list').getByText('Hausbank', { exact: true }).click()
	await expect(alice.locator('.entry-details').getByText('bob-account')).toBeVisible({ timeout: 20_000 })
})

test('opens a database shared read-only with a group', async ({ browser }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-group-ro-${Date.now()}.kdbx`)
	share(name, SHARE_GROUP, GROUP, READ_ONLY)
	const bob = await signedIn(browser, BOB)

	await openShared(bob, name)
	await expect(bob.getByText('You can only read this database')).toBeVisible()
	await unlock(bob)
	await expect(bob.getByRole('button', { name: 'New entry' })).toBeDisabled()
})
