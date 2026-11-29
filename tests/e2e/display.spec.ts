import type { Locator, Page } from '@playwright/test'

import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { attempt, DIR, fetchFromStorage, keepassxcExport, login, openInFiles, seedDatabase, unlock } from './helpers.ts'

test.beforeEach(async ({ page }) => {
	await login(page)
})

/** Titles in the order the list shows them. */
async function order(list: Locator, titles: string[]): Promise<string[]> {
	const placed = await Promise.all(titles.map(async (title) => ({ title, y: (await list.getByText(title, { exact: true }).first().boundingBox())?.y ?? -1 })))
	return placed.sort((a, b) => a.y - b.y).map(({ title }) => title)
}

async function openInternet(page: Page, name: string): Promise<Locator> {
	await openInFiles(page, name)
	await unlock(page)
	await page.getByRole('link', { name: 'Internet', exact: true }).click()
	const list = page.locator('.entry-list')
	await expect(list.getByText('GitHub', { exact: true })).toBeVisible()
	return list
}

test('sorts the entry list and keeps the choice after a reload', async ({ page }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-sort-${Date.now()}.kdbx`)
	const titles = ['GitHub', 'GitHub API (reference)']
	let list = await openInternet(page, name)
	await expect.poll(() => order(list, titles)).toEqual(titles)

	await page.getByRole('button', { name: 'Sort and display' }).click()
	await page.getByText('Descending', { exact: true }).click()
	await page.keyboard.press('Escape')
	await expect.poll(() => order(list, titles)).toEqual([...titles].reverse())

	await page.reload()
	await unlock(page)
	await page.getByRole('link', { name: 'Internet', exact: true }).click()
	list = page.locator('.entry-list')
	await expect(list.getByText('GitHub', { exact: true })).toBeVisible()
	await expect.poll(() => order(list, titles)).toEqual([...titles].reverse())
})

test('shows an entry\'s color as a marker in the list and saves it for KeePassXC', async ({ page }) => {
	const name = seedDatabase('keepassxc-password.kdbx', `e2e-color-${Date.now()}.kdbx`)
	const list = await openInternet(page, name)
	await list.getByText('GitHub', { exact: true }).click()
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await page.getByLabel('Background color').fill('#00aa00')
	await page.getByRole('button', { name: 'Save', exact: true }).click()

	const row = page.locator('.entry-list__items li').filter({ has: page.getByText('GitHub', { exact: true }) })
	await expect(row.locator('.entry-list__color')).toHaveCSS('background-color', 'rgb(0, 170, 0)')
	const colorOfGitHub = () => {
		const xml = keepassxcExport(fetchFromStorage(name))
		const entry = xml.slice(xml.lastIndexOf('<Entry>', xml.indexOf('<Value>GitHub</Value>')))
		return /<BackgroundColor>([^<]*)<\/BackgroundColor>/.exec(entry)?.[1]?.toLowerCase() ?? ''
	}
	await expect.poll(() => attempt(colorOfGitHub), { timeout: 20_000 }).toBe('#00aa00')
})

test('says before saving that excluding an entry raises a KDBX 3 database to 4.1', async ({ page }) => {
	const name = seedDatabase('keepassxc-password-keyfile.kdbx', `e2e-kdbx3-${Date.now()}.kdbx`)
	seedDatabase('keepassxc-keyfile.keyx', 'keepassxc-keyfile.keyx')
	await page.goto(`/apps/files/files?dir=/${DIR}`)
	await page.locator(`[data-cy-files-list-row-name="${name}"] [data-cy-files-list-row-name-link]`).click()
	await page.waitForURL(/\/apps\/keenext\//)
	await page.getByRole('button', { name: 'Key file from Nextcloud' }).click()
	const picker = page.getByRole('dialog', { name: 'Choose key file' })
	await picker.getByText('keepassxc-keyfile.keyx').click()
	await picker.getByRole('button', { name: 'Use as key file' }).click()
	await unlock(page)

	await page.locator('.entry-list').getByText('Keyfile entry', { exact: true }).click({ timeout: 20_000 })
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	const hint = page.getByText('Saves this KDBX 3 database as KDBX 4.1.', { exact: false })
	await expect(hint).toHaveCount(0)
	await page.getByText('Exclude from the health check', { exact: true }).click()
	await expect(hint).toBeVisible()
	await page.getByRole('button', { name: 'Save', exact: true }).click()

	// Header: signature (8 bytes), then minor and major version
	const version = () => {
		const data = readFileSync(fetchFromStorage(name))
		return `${data.readUInt16LE(10)}.${data.readUInt16LE(8)}`
	}
	await expect.poll(() => attempt(version), { timeout: 20_000 }).toBe('4.1')
	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await expect(page.getByText('Exclude from the health check', { exact: true })).toBeVisible()
	await expect(hint).toHaveCount(0)
})
