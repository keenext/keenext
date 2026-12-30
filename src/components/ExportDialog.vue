<template>
	<NcDialog
		:name="t('keenext', 'Export database')"
		:buttons="buttons"
		@update:open="(open) => open || emit('close')">
		<div class="export">
			<NcCheckboxRadioSwitch
				v-model="format"
				value="xml"
				type="radio"
				name="export-format">
				{{ t('keenext', 'KeePass XML (KeePass, KeePassXC: everything including history and attachments)') }}
			</NcCheckboxRadioSwitch>
			<NcCheckboxRadioSwitch
				v-model="format"
				value="csv"
				type="radio"
				name="export-format">
				{{ t('keenext', 'CSV (KeePassXC columns: no attachments, history or custom attributes)') }}
			</NcCheckboxRadioSwitch>
			<NcNoteCard v-if="format === 'csv'" type="info">
				{{ t('keenext', 'Import the CSV file into another password manager instead of opening it in a spreadsheet program: the values are exported unchanged, and a spreadsheet program may run one that starts with = as a formula.') }}
			</NcNoteCard>
			<NcNoteCard type="warning">
				{{ t('keenext', 'The export contains all passwords unencrypted. It is downloaded to this device only; delete it when you no longer need it.') }}
			</NcNoteCard>
			<NcCheckboxRadioSwitch v-model="understood">
				{{ t('keenext', 'I understand that the file is not encrypted') }}
			</NcCheckboxRadioSwitch>
		</div>
	</NcDialog>
</template>

<script setup lang="ts">
import type { OpenDatabase } from '@/stores/vault'

import { computed, ref } from 'vue'
import NcCheckboxRadioSwitch from '@nextcloud/vue/components/NcCheckboxRadioSwitch'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { exportCsv, exportXml } from '@/core/transfer'
import { t } from '@/l10n'
import { downloadBlob } from '@/services/download'

const props = defineProps<{
	database: OpenDatabase
}>()

const emit = defineEmits<{
	close: []
}>()

const format = ref<'xml' | 'csv'>('xml')
const understood = ref(false)
const busy = ref(false)

async function download(): Promise<boolean> {
	const session = props.database.session
	if (!session) {
		return false
	}
	const db = session.db
	busy.value = true
	try {
		const base = props.database.name.replace(/\.kdbx$/i, '')
		if (format.value === 'xml') {
			const xml = await exportXml(db)
			// Locked while the XML was built: the export would hand out what locking dropped.
			if (props.database.session !== session) {
				return false
			}
			downloadBlob(`${base}.xml`, xml, 'application/xml')
		} else {
			downloadBlob(`${base}.csv`, exportCsv(db), 'text/csv')
		}
		emit('close')
		return true
	} finally {
		busy.value = false
	}
}

const buttons = computed(() => [
	{ label: t('keenext', 'Cancel'), callback: () => emit('close') },
	{
		label: t('keenext', 'Download'),
		variant: 'primary' as const,
		disabled: !understood.value || busy.value,
		callback: async () => (await download()) || false,
	},
])
</script>

<style scoped>
.export {
	display: flex;
	flex-direction: column;
	gap: 8px;
}
</style>
