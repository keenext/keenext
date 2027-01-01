<template>
	<NcAppNavigation :aria-label="t('keenext', 'Databases')">
		<template #list>
			<NcAppNavigationCaption v-if="vault.databases.length > 0" :name="t('keenext', 'Open databases')" />
			<NcAppNavigationItem
				v-for="database in vault.databases"
				:key="database.id"
				:name="database.name"
				:title="database.path"
				:active="database.id === vault.activeId && !database.session"
				:allowCollapse="database.session !== null"
				:open="database.id === vault.activeId"
				@click="selectDatabase(database.id)">
				<template #icon>
					<NcLoadingIcon v-if="database.saving" :size="20" />
					<NcIconSvgWrapper v-else :path="database.session ? mdiShieldKeyOutline : mdiLock" />
				</template>
				<template v-if="database.dirty" #counter>
					<span class="unsaved-dot" :title="t('keenext', 'Unsaved changes')" />
				</template>
				<template #actions>
					<template v-if="database.session">
						<NcActionButton :disabled="!database.writable" closeAfterClick @click="vault.save(database.id)">
							<template #icon>
								<NcIconSvgWrapper :path="mdiContentSave" />
							</template>
							{{ t('keenext', 'Save') }}
						</NcActionButton>
						<NcActionButton closeAfterClick @click="databaseSettings = database.id">
							<template #icon>
								<NcIconSvgWrapper :path="mdiCog" />
							</template>
							{{ t('keenext', 'Database settings') }}
						</NcActionButton>
						<NcActionButton closeAfterClick @click="report = database.id">
							<template #icon>
								<NcIconSvgWrapper :path="mdiShieldCheckOutline" />
							</template>
							{{ t('keenext', 'Health check') }}
						</NcActionButton>
						<NcActionButton v-if="database.writable" closeAfterClick @click="importInto = database.id">
							<template #icon>
								<NcIconSvgWrapper :path="mdiDatabaseImportOutline" />
							</template>
							{{ t('keenext', 'Import…') }}
						</NcActionButton>
						<NcActionButton closeAfterClick @click="exportFrom = database.id">
							<template #icon>
								<NcIconSvgWrapper :path="mdiDatabaseExportOutline" />
							</template>
							{{ t('keenext', 'Export…') }}
						</NcActionButton>
						<NcActionButton closeAfterClick @click="leaving(database.id, () => vault.lock(database.id))">
							<template #icon>
								<NcIconSvgWrapper :path="mdiLock" />
							</template>
							{{ t('keenext', 'Lock') }}
						</NcActionButton>
					</template>
					<NcActionButton closeAfterClick @click="leaving(database.id, () => vault.close(database.id))">
						<template #icon>
							<NcIconSvgWrapper :path="mdiClose" />
						</template>
						{{ t('keenext', 'Close') }}
					</NcActionButton>
				</template>

				<GroupTreeItem
					v-if="database.session && database.id === vault.activeId"
					:key="rootGroup(database).uuid.id"
					:database="database"
					:group="rootGroup(database)" />
			</NcAppNavigationItem>
		</template>

		<template #footer>
			<ul class="app-navigation-footer">
				<NcAppNavigationItem :name="t('keenext', 'Open database')" @click="closeThen(() => emit('openDatabase'))">
					<template #icon>
						<NcIconSvgWrapper :path="mdiFolderOpenOutline" />
					</template>
				</NcAppNavigationItem>
				<NcAppNavigationItem :name="t('keenext', 'New database')" @click="closeThen(() => emit('newDatabase'))">
					<template #icon>
						<NcIconSvgWrapper :path="mdiPlus" />
					</template>
				</NcAppNavigationItem>
				<NcAppNavigationItem :name="t('keenext', 'Settings')" @click="closeThen(() => emit('openSettings'))">
					<template #icon>
						<NcIconSvgWrapper :path="mdiCog" />
					</template>
				</NcAppNavigationItem>
			</ul>
		</template>

		<ImportDialog
			v-if="importInto !== null"
			:database="vault.databases.find((database) => database.id === importInto)!"
			@close="importInto = null" />
		<ExportDialog
			v-if="exportFrom !== null"
			:database="vault.databases.find((database) => database.id === exportFrom)!"
			@close="exportFrom = null" />
		<ReportDialog
			v-if="report !== null"
			:database="vault.databases.find((database) => database.id === report)!"
			@close="report = null" />
		<DatabaseSettingsDialog
			v-if="databaseSettings !== null"
			:database="vault.databases.find((database) => database.id === databaseSettings)!"
			@close="databaseSettings = null" />
	</NcAppNavigation>
</template>

<script setup lang="ts">
import type { KdbxGroup } from 'kdbxweb'
import type { OpenDatabase } from '@/stores/vault'

import { mdiClose, mdiCog, mdiContentSave, mdiDatabaseExportOutline, mdiDatabaseImportOutline, mdiFolderOpenOutline, mdiLock, mdiPlus, mdiShieldCheckOutline, mdiShieldKeyOutline } from '@mdi/js'
import { ref, watch } from 'vue'
import NcActionButton from '@nextcloud/vue/components/NcActionButton'
import NcAppNavigation from '@nextcloud/vue/components/NcAppNavigation'
import NcAppNavigationCaption from '@nextcloud/vue/components/NcAppNavigationCaption'
import NcAppNavigationItem from '@nextcloud/vue/components/NcAppNavigationItem'
import NcIconSvgWrapper from '@nextcloud/vue/components/NcIconSvgWrapper'
import NcLoadingIcon from '@nextcloud/vue/components/NcLoadingIcon'
import DatabaseSettingsDialog from './DatabaseSettingsDialog.vue'
import ExportDialog from './ExportDialog.vue'
import GroupTreeItem from './GroupTreeItem.vue'
import ImportDialog from './ImportDialog.vue'
import ReportDialog from './ReportDialog.vue'
import { useNavigation } from '@/composables/useNavigation'
import { t } from '@/l10n'
import { useVaultStore } from '@/stores/vault'

const emit = defineEmits<{
	openDatabase: []
	newDatabase: []
	openSettings: []
}>()

const vault = useVaultStore()
const navigation = useNavigation()
const databaseSettings = ref<string | null>(null)
const report = ref<string | null>(null)
const importInto = ref<string | null>(null)
const exportFrom = ref<string | null>(null)

// Locking or closing a database closes its dialogs: they show its contents and act on its session.
watch(() => vault.databases.map((database) => database.session), () => {
	for (const dialog of [databaseSettings, report, importInto, exportFrom]) {
		if (dialog.value !== null && !vault.isUnlocked(dialog.value)) {
			dialog.value = null
		}
	}
})

async function selectDatabase(id: string): Promise<void> {
	if (id !== vault.activeId && !(await vault.confirmDiscardEdits())) {
		return
	}
	vault.activeId = id
	// A locked database has no groups to pick from, so the unlock form should be visible.
	if (!vault.databases.find((database) => database.id === id)?.session) {
		navigation.close()
	}
}

/** Locking or closing the active database closes its editor too. */
async function leaving(id: string, action: () => Promise<unknown>): Promise<void> {
	if (id !== vault.activeId || await vault.confirmDiscardEdits()) {
		await action()
	}
}

function closeThen(action: () => void): void {
	navigation.close()
	action()
}

/** Reads the revision so the tree re-renders when a sync replaces the database instance. */
function rootGroup(database: OpenDatabase): KdbxGroup {
	void database.revision
	return database.session!.db.getDefaultGroup()
}
</script>

<style scoped>
.unsaved-dot {
	display: inline-block;
	width: 8px;
	height: 8px;
	border-radius: 50%;
	background: var(--color-warning);
}

.app-navigation-footer {
	padding: var(--app-navigation-padding, 4px);
}
</style>
