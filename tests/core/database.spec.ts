import { BinaryStream, ByteUtils, Consts, Kdbx, KdbxError } from 'kdbxweb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FAST_KDF, newDatabase } from '../helpers/databases.ts'
import {
	CostlyKdfError,
	createCredentials,
	createdKeyFileName,
	createKeyFile,
	DatabaseOpenError,
	DEFAULT_KDF_LIMITS,
	kdfLimitsAllowing,
	MAX_DECOMPRESSED_BYTES,
	openDatabase,
	prepareCredentials,
	readKdf,
	saveDatabase,
	setCredentials,
	setKdf,
	UnreadableSaveError,
} from '@/core/database'
import { loadXmlDatabase } from '@/core/transfer'

const credentials = () => createCredentials({ password: 'test' })

/** Just the outer header: enough for the KDF check, which must not derive anything. */
function headerOnly(db: Kdbx): ArrayBuffer {
	const stm = new BinaryStream()
	db.header.generateSalts()
	db.header.write(stm)
	return stm.getWrittenBytes()
}

async function kdbx3File(rounds: number): Promise<ArrayBuffer> {
	const db = newDatabase()
	db.setVersion(3)
	db.header.keyEncryptionRounds = rounds
	return saveDatabase(db)
}

describe('key derivation limits', () => {
	it('reads the key derivation from the header', async () => {
		expect(readKdf(await saveDatabase(newDatabase()))).toEqual(FAST_KDF)
		expect(readKdf(await kdbx3File(1000))).toEqual({ type: 'aes', rounds: 1000 })
		expect(readKdf(new Uint8Array([1, 2, 3]))).toBeUndefined()
	})

	it('refuses Argon2 settings beyond the limits before deriving anything', async () => {
		const db = newDatabase()
		setKdf(db, { type: 'argon2id', memory: 64 * 1024 ** 3, iterations: 2, parallelism: 1 })
		const error = await openDatabase(headerOnly(db), credentials()).catch((cause: unknown) => cause)
		expect(error).toBeInstanceOf(CostlyKdfError)
		expect((error as CostlyKdfError).kdf).toEqual({ type: 'argon2id', memory: 64 * 1024 ** 3, iterations: 2, parallelism: 1 })
	})

	it('opens once the limits allow the file\'s AES-KDF rounds', async () => {
		const file = await kdbx3File(2000)
		const limits = { ...DEFAULT_KDF_LIMITS, aesRounds: 1000 }
		const error = await openDatabase(file, credentials(), { kdfLimits: limits }).catch((cause: unknown) => cause)
		expect(error).toBeInstanceOf(CostlyKdfError)

		const db = await openDatabase(file, credentials(), { kdfLimits: kdfLimitsAllowing((error as CostlyKdfError).kdf, limits) })
		expect(db.versionMajor).toBe(3)
	})

	it('rejects with the abort reason when the signal is aborted', async () => {
		const controller = new AbortController()
		controller.abort()
		await expect(openDatabase(await kdbx3File(1000), credentials(), { signal: controller.signal }))
			.rejects.toMatchObject({ name: 'AbortError' })
	})
})

describe('decompression limit', () => {
	const MiB = 1024 ** 2

	afterEach(() => {
		vi.restoreAllMocks()
	})

	/** A file far smaller than the attachment of zeros it unpacks to. */
	async function compressedFile(size: number): Promise<ArrayBuffer> {
		const db = newDatabase()
		db.createEntry(db.getDefaultGroup()).binaries.set('zeros.bin', await db.createBinary(new ArrayBuffer(size)))
		return saveDatabase(db)
	}

	async function gzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
		return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
	}

	it('refuses a file that unpacks to more than the limit', async () => {
		const file = await compressedFile(2 * MiB)
		expect(file.byteLength).toBeLessThan(MiB)
		const error = await openDatabase(file, credentials(), { maxDecompressedBytes: MiB }).catch((cause: unknown) => cause)
		expect(error).toBeInstanceOf(DatabaseOpenError)
		expect((error as DatabaseOpenError).reason).toBe('too-large')

		await expect(openDatabase(file, credentials())).resolves.toBeInstanceOf(Kdbx)
	})

	it('refuses an XML import that unpacks to more than the limit', async () => {
		const db = newDatabase()
		db.setVersion(3)
		db.createEntry(db.getDefaultGroup()).binaries.set('one.bin', await db.createBinary(new ArrayBuffer(1)))
		const zeros = ByteUtils.bytesToBase64(await gzip(new Uint8Array(2 * MiB)))
		const xml = (await db.saveXml()).replace(/<Binaries>[\s\S]*?<\/Binaries>/, `<Binaries><Binary ID="0" Compressed="True">${zeros}</Binary></Binaries>`)
		expect(xml).toContain(zeros)
		const error = await loadXmlDatabase(xml, MiB).catch((cause: unknown) => cause)
		expect((error as DatabaseOpenError).reason).toBe('too-large')
		await expect(loadXmlDatabase(xml)).resolves.toBeInstanceOf(Kdbx)
	})

	it('refuses to save what would not open again because it unpacks to too much', async () => {
		vi.spyOn(Kdbx, 'load').mockRejectedValueOnce(
			new KdbxError(Consts.ErrorCodes.Unsupported, `decompressed data exceeds the limit of ${MAX_DECOMPRESSED_BYTES} bytes`),
		)
		const error = await saveDatabase(newDatabase()).catch((cause: unknown) => cause)
		expect(error).toBeInstanceOf(UnreadableSaveError)
		expect(((error as UnreadableSaveError).cause as DatabaseOpenError).reason).toBe('too-large')
	})

	it('still reports other unsupported content as such', async () => {
		const file = await saveDatabase(newDatabase())
		vi.spyOn(Kdbx, 'load').mockRejectedValueOnce(new KdbxError(Consts.ErrorCodes.Unsupported, 'cipher'))
		const error = await openDatabase(file, credentials()).catch((cause: unknown) => cause)
		expect((error as DatabaseOpenError).reason).toBe('unsupported')
	})
})

describe('createKeyFile', () => {
	it('writes a version 2.0 XML key file that alone opens a database', async () => {
		const keyFile = await createKeyFile()
		const xml = new TextDecoder().decode(keyFile)
		expect(xml).toContain('<Version>2.0</Version>')
		expect(new TextDecoder().decode(await createKeyFile())).not.toBe(xml)

		const db = newDatabase()
		setCredentials(db, await prepareCredentials({ keyFile }))
		const reopened = await openDatabase(await saveDatabase(db), createCredentials({ keyFile }))
		expect(reopened.getDefaultGroup().name).toBe('Test')
		await expect(openDatabase(await saveDatabase(db), credentials())).rejects.toThrow()
	})
})

describe('createdKeyFileName', () => {
	it('adds date and time, so that every key file gets a name of its own', () => {
		expect(createdKeyFileName('Club', new Date(2026, 11, 8, 9, 5, 3))).toBe('Club 2026-12-08 09-05-03.keyx')
	})
})
