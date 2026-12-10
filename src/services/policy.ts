import { loadState } from '@nextcloud/initial-state'

/** What the admin allows and what the server offers; fixed for the page's lifetime. */
export interface Policy {
	/** Breach check and favicon downloads. */
	externalRequests: boolean
	/** Key files chosen from, and remembered in, Nextcloud. */
	nextcloudKeyFiles: boolean
	/** Whether Nextcloud keeps earlier versions of the user's files. */
	fileVersions: boolean
}

export const policy: Readonly<Policy> = Object.freeze({
	externalRequests: true,
	nextcloudKeyFiles: true,
	fileVersions: true,
	...loadState<Partial<Policy>>('keenext', 'policy', {}),
})
