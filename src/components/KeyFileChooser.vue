<template>
	<div class="key-file">
		<div v-if="modelValue" class="key-file__selected">
			<NcIconSvgWrapper :path="mdiFileKey" :size="20" />
			<span class="key-file__name" :title="modelValue.path ?? modelValue.name">{{ modelValue.name }}</span>
			<span class="key-file__source">{{ modelValue.fileId !== undefined ? t('keenext', 'from Nextcloud') : t('keenext', 'from this device') }}</span>
			<IconButton :label="t('keenext', 'Remove key file')" :path="mdiClose" @click="emit('update:modelValue', null)" />
		</div>
		<div v-else class="key-file__buttons">
			<NcButton wide @click="input?.click()">
				<template #icon>
					<NcIconSvgWrapper :path="mdiUpload" />
				</template>
				{{ t('keenext', 'Key file from this device') }}
			</NcButton>
			<NcButton v-if="policy.nextcloudKeyFiles" wide @click="chooseFromCloud">
				<template #icon>
					<NcIconSvgWrapper :path="mdiCloudOutline" />
				</template>
				{{ t('keenext', 'Key file from Nextcloud') }}
			</NcButton>
			<NcButton
				v-if="createBaseName"
				wide
				:disabled="creating"
				@click="create">
				<template #icon>
					<NcIconSvgWrapper :path="mdiKeyPlus" />
				</template>
				{{ t('keenext', 'Create key file') }}
			</NcButton>
			<input
				ref="input"
				type="file"
				hidden
				@change="chooseLocal">
		</div>
		<NcNoteCard v-if="modelValue?.created" type="info">
			{{ t('keenext', 'The key file {name} was downloaded to this device. Keep it outside Nextcloud and keep a copy: without it the database cannot be opened.', { name: modelValue.name }) }}
		</NcNoteCard>
		<NcNoteCard v-else-if="modelValue?.fileId !== undefined && besideDatabase" type="warning">
			{{ t('keenext', 'This key file lies in the same folder as the database, so everyone who can open that folder, and the server, has it as well. Keep key files on your devices instead.') }}
		</NcNoteCard>
		<NcNoteCard v-else-if="modelValue?.fileId !== undefined && !quiet" type="warning">
			{{ t('keenext', 'A key file stored in Nextcloud can be read by the server and by everyone the folder is shared with. It protects more when it stays on your devices.') }}
		</NcNoteCard>
		<p v-if="!policy.nextcloudKeyFiles && !modelValue" class="key-file__hint">
			{{ t('keenext', 'Your administrator does not allow key files stored in Nextcloud.') }}
		</p>
	</div>
</template>

<script setup lang="ts">
import type { KeyFileChoice } from '@/services/keyFile'

import { mdiClose, mdiCloudOutline, mdiFileKey, mdiKeyPlus, mdiUpload } from '@mdi/js'
import { computed, ref } from 'vue'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcIconSvgWrapper from '@nextcloud/vue/components/NcIconSvgWrapper'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import IconButton from './IconButton.vue'
import { createdKeyFileName, createKeyFile } from '@/core/database'
import { t } from '@/l10n'
import { downloadBlob } from '@/services/download'
import { pickKeyFile } from '@/services/filePicker'
import { policy } from '@/services/policy'

const props = defineProps<{
	modelValue: KeyFileChoice | null
	/** Folder of the database: the Nextcloud picker opens there, and a key file from it gets the stronger warning. */
	databaseFolder?: string
	/** Start of the file name for "Create key file", which adds date and time; without it the button is not offered. */
	createBaseName?: string
	/** Warn only about a key file next to the database, for one that is already in use. */
	quiet?: boolean
}>()

const emit = defineEmits<{
	'update:modelValue': [value: KeyFileChoice | null]
}>()

const input = ref<HTMLInputElement>()
const creating = ref(false)

const besideDatabase = computed(() => {
	const path = props.modelValue?.path
	return path !== undefined && props.databaseFolder !== undefined
		&& (path.slice(0, path.lastIndexOf('/')) || '/') === props.databaseFolder
})

async function chooseFromCloud(): Promise<void> {
	const file = await pickKeyFile(props.databaseFolder)
	if (file) {
		emit('update:modelValue', { name: file.name, fileId: file.fileId, path: file.path })
	}
}

async function chooseLocal(event: Event): Promise<void> {
	const target = event.target as HTMLInputElement
	const file = target.files?.[0]
	if (file) {
		emit('update:modelValue', { name: file.name, data: new Uint8Array(await file.arrayBuffer()) })
	}
	target.value = ''
}

/** Ignores a second click while the first is under way: each would download a key file of its own. */
async function create(): Promise<void> {
	if (creating.value) {
		return
	}
	creating.value = true
	try {
		const name = createdKeyFileName(props.createBaseName!)
		const data = await createKeyFile()
		downloadBlob(name, data as Uint8Array<ArrayBuffer>, 'application/xml')
		emit('update:modelValue', { name, data, created: true })
	} finally {
		creating.value = false
	}
}
</script>

<style scoped>
.key-file {
	display: flex;
	flex-direction: column;
	gap: 8px;
}

.key-file__selected,
.key-file__buttons {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
}

.key-file__name {
	font-weight: bold;
	overflow-wrap: anywhere;
}

.key-file__source,
.key-file__hint {
	color: var(--color-text-maxcontrast);
}

.key-file__hint {
	margin: 0;
	font-size: 0.9em;
}
</style>
