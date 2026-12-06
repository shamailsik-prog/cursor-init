import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import type { SpineStore } from "@/platform/spine/store"
import {
  assertDocumentObjectS3Configuration,
  deleteS3Payload,
  isDocumentObjectS3Configured,
  readS3Payload,
  resetDocumentObjectS3ClientForTests,
  writeS3Payload,
} from "@/platform/documents/documentObjectS3"
import {
  DocumentObjectConfigurationError,
  DocumentObjectStoreError,
  VAULT_CODE,
} from "@/platform/documents/documentObjectStoreTypes"

export { DocumentObjectConfigurationError, DocumentObjectStoreError }

const OBJECT_FORMAT_VERSION = 1
const NONCE_BYTES = 12
const TAG_BYTES = 16
export const FS_STORAGE_SCHEME = "fs://"
export const S3_STORAGE_SCHEME = "s3://"
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/

export type DocumentObjectPutInput = {
  store: SpineStore
  firmId: string
  docId: string
  bytes: Buffer
  contentHash: string
  mimeType: string
}

export type DocumentObjectPutResult = {
  storagePath: string
  objectVersion: number
  byteSize: number
  mimeType: string
}

export type DocumentObjectBackendKind = "memory" | "fs" | "s3"

/** A computed env read. esbuild does not fold `process.env[name]`. */
function runtimeEnv(name: string): string {
  return (process.env[name] ?? "").trim()
}

/**
 * True when memory and filesystem document bytes must be refused.
 *
 * Production is any of these:
 * - the foldable `process.env.NODE_ENV === "production"`. A Next production
 *   build and the deployed functions bundle replace that identifier, so a
 *   later runtime value of development still refuses;
 * - `NODE_ENV` after trim and lowercase equals `production` (`Production`,
 *   `production `);
 * - `K_SERVICE` or `FUNCTION_TARGET` is set.
 *
 * Dev backends unlock only when `FUNCTIONS_EMULATOR` trims to the literal
 * `true`, `FIREBASE_CONFIG` is non-blank, and none of those production
 * signals hold (FA-F18-008). `FUNCTIONS_EMULATOR` by itself on a production
 * deploy does not unlock.
 */
export function documentObjectDeployedProduction(): boolean {
  const normalizedProduction = runtimeEnv("NODE_ENV").toLowerCase() === "production"
  const hosted = runtimeEnv("K_SERVICE") !== "" || runtimeEnv("FUNCTION_TARGET") !== ""
  const buildTimeProduction = process.env.NODE_ENV === "production"
  const production = buildTimeProduction || normalizedProduction || hosted
  const emulator = runtimeEnv("FUNCTIONS_EMULATOR") === "true"
  const firebaseConfig = runtimeEnv("FIREBASE_CONFIG") !== ""
  if (emulator && firebaseConfig && !production) return false
  return production
}

function explicitBackendFromEnv(): DocumentObjectBackendKind | null {
  const raw = process.env.SIKANDER_DOCUMENT_OBJECT_BACKEND?.trim().toLowerCase()
  if (!raw) return null
  if (raw === "s3" || raw === "r2") return "s3"
  if (raw === "fs") return "fs"
  if (raw === "memory") return "memory"
  throw new DocumentObjectConfigurationError(
    `unsupported SIKANDER_DOCUMENT_OBJECT_BACKEND value: ${raw}`,
    VAULT_CODE.backendUnsupported
  )
}

/**
 * The vault backend for this call. Every object-store operation starts here, and in production it
 * returns "s3" (with the four S3 settings present) or throws: fs and memory never run in production.
 */
export function resolveDocumentObjectBackendKind(): DocumentObjectBackendKind {
  const explicit = explicitBackendFromEnv()
  if (documentObjectDeployedProduction()) {
    if (explicit === "fs" || explicit === "memory") {
      throw new DocumentObjectConfigurationError(
        "production requires S3-compatible document object storage (R2); fs and memory backends are forbidden",
        VAULT_CODE.backendUnsupported
      )
    }
    if (!isDocumentObjectS3Configured()) {
      throw new DocumentObjectConfigurationError(
        "production requires S3-compatible document object storage (configure Cloudflare R2 / S3 env vars)",
        VAULT_CODE.s3Unconfigured
      )
    }
    return "s3"
  }
  if (explicit) return explicit
  if (process.env.SIKANDER_DOCUMENT_OBJECT_ROOT?.trim()) return "fs"
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") return "memory"
  if (isDocumentObjectS3Configured()) return "s3"
  return "memory"
}

export function activeStorageScheme(): string {
  return resolveDocumentObjectBackendKind() === "s3" ? S3_STORAGE_SCHEME : FS_STORAGE_SCHEME
}

/** Exactly 64 hex characters. Buffer.from(hex) stops at the first bad pair, so it cannot be the check. */
const ENCRYPTION_KEY_HEX = /^[0-9a-fA-F]{64}$/

function encryptionKey(): Buffer {
  const raw = process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY?.trim()
  if (!raw) {
    throw new DocumentObjectConfigurationError("SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY is not set", VAULT_CODE.keyMissing)
  }
  if (!ENCRYPTION_KEY_HEX.test(raw)) {
    throw new DocumentObjectConfigurationError(
      "SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY must be 64 hex characters (32 bytes)",
      VAULT_CODE.keyMalformed
    )
  }
  const key = Buffer.from(raw, "hex")
  if (key.every((byte) => byte === key[0])) {
    throw new DocumentObjectConfigurationError(
      "SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY must not be one byte repeated (all-zero, all-ff and the like)",
      VAULT_CODE.keyMalformed
    )
  }
  return key
}

export function assertDocumentObjectIngestAllowed(): void {
  if (!process.env.SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY?.trim()) {
    throw new DocumentObjectConfigurationError(
      "document object encryption key is required before ingest is accepted",
      VAULT_CODE.keyMissing
    )
  }
  // A malformed key refuses the upload here (503), before anything is written.
  encryptionKey()
  const kind = resolveDocumentObjectBackendKind()
  if (kind === "fs" && !process.env.SIKANDER_DOCUMENT_OBJECT_ROOT?.trim()) {
    throw new DocumentObjectConfigurationError(
      "SIKANDER_DOCUMENT_OBJECT_ROOT is required before ingest is accepted",
      VAULT_CODE.rootMissing
    )
  }
  // Every S3 setting, not only their presence: a bad one is a 503 here, before the upload is read.
  if (kind === "s3") assertDocumentObjectS3Configuration()
}

export function isSafeDocumentObjectId(value: string): boolean {
  return SAFE_SEGMENT.test(value)
}

export function validateDocumentObjectIdentity(firmId: string, docId: string): void {
  if (!isSafeDocumentObjectId(firmId) || !isSafeDocumentObjectId(docId)) {
    throw new Error("document object identity failed path safety validation")
  }
}

export function buildDocumentStoragePath(firmId: string, docId: string, objectVersion: number): string {
  validateDocumentObjectIdentity(firmId, docId)
  return `${activeStorageScheme()}${firmId}/documents/${docId}/v${objectVersion}`
}

export function encryptPlaintext(plaintext: Buffer): Buffer {
  const key = encryptionKey()
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([Buffer.from([OBJECT_FORMAT_VERSION]), nonce, ciphertext, tag])
}

export function decryptDocumentObjectPayload(payload: Buffer): Buffer {
  if (payload.length < 1 + NONCE_BYTES + TAG_BYTES) {
    throw new Error("document object payload is truncated")
  }
  const version = payload[0]
  if (version !== OBJECT_FORMAT_VERSION) {
    throw new Error(`unsupported document object format version ${version}`)
  }
  const nonce = payload.subarray(1, 1 + NONCE_BYTES)
  const tag = payload.subarray(payload.length - TAG_BYTES)
  const ciphertext = payload.subarray(1 + NONCE_BYTES, payload.length - TAG_BYTES)
  const key = encryptionKey()
  const decipher = createDecipheriv("aes-256-gcm", key, nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

function assertExpectedHash(
  store: SpineStore,
  firmId: string,
  bytes: Buffer,
  expectedContentHash: string
): void {
  const actual = store.hashKey(firmId, bytes)
  if (actual !== expectedContentHash) {
    throw new Error("document object integrity check failed: content hash mismatch")
  }
}

const memoryObjects = new Map<string, Buffer>()

let testHookFailNextRead = false
let testHookReadError: Error | null = null
const testHookTransientPaths = new Set<string>()
let testHookFailNextDelete = false

function refuseEmptyObjectFile(payload: Buffer): Buffer {
  if (payload.length === 0) {
    const err = new Error("document object file is empty") as Error & { code: string }
    err.code = "OBJECT_EMPTY"
    throw err
  }
  return payload
}

export function assertDocumentObjectTestHooksAllowed(): void {
  if (process.env.NODE_ENV === "production") {
    throw new DocumentObjectConfigurationError(
      "document object test hooks are not available when NODE_ENV=production",
      VAULT_CODE.backendUnsupported
    )
  }
}

/** Test-only: force the next readPayload call to fail (FA-D16-003 verification). */
export function __testHookFailNextDocumentObjectRead(err?: Error): void {
  assertDocumentObjectTestHooksAllowed()
  if (err) testHookReadError = err
  else testHookFailNextRead = true
}

/** Test-only: every read of this path throws a transient error until cleared. */
export function __testHookFailDocumentObjectReadsFor(storagePath: string): void {
  assertDocumentObjectTestHooksAllowed()
  testHookTransientPaths.add(storagePath)
}

/** Test-only: clear forced read failures. */
export function __testHookClearDocumentObjectReadFailures(): void {
  assertDocumentObjectTestHooksAllowed()
  testHookFailNextRead = false
  testHookReadError = null
  testHookTransientPaths.clear()
}

/** Test-only: force the next strict delete to fail (FA-D16-003 rollback logging). */
export function __testHookFailNextDocumentObjectDelete(): void {
  assertDocumentObjectTestHooksAllowed()
  testHookFailNextDelete = true
}

export function objectRoot(): string {
  const root = process.env.SIKANDER_DOCUMENT_OBJECT_ROOT?.trim()
  if (!root) {
    throw new DocumentObjectConfigurationError("SIKANDER_DOCUMENT_OBJECT_ROOT is not set", VAULT_CODE.rootMissing)
  }
  return path.resolve(root)
}

export function filesystemPathForStoragePath(storagePath: string): string {
  if (!storagePath.startsWith(FS_STORAGE_SCHEME)) {
    throw new Error("document storagePath must use fs:// scheme")
  }
  const relative = storagePath.slice(FS_STORAGE_SCHEME.length)
  const segments = relative.split("/").filter(Boolean)
  for (const segment of segments) {
    // SAFE_SEGMENT already admits the "v1" version segment.
    if (!SAFE_SEGMENT.test(segment)) {
      throw new Error("document object path segment failed safety validation")
    }
  }
  const root = objectRoot()
  const filePath = path.resolve(root, ...segments) + ".enc"
  const relativeToRoot = path.relative(root, filePath)
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    throw new Error("document object path escapes storage root")
  }
  return filePath
}

async function writePayload(storagePath: string, payload: Buffer): Promise<void> {
  const kind = resolveDocumentObjectBackendKind()
  if (kind === "memory") {
    if (memoryObjects.has(storagePath)) {
      throw new Error("document object already exists (immutable)")
    }
    memoryObjects.set(storagePath, payload)
    return
  }
  if (kind === "s3") {
    await writeS3Payload(storagePath, payload)
    return
  }
  const filePath = filesystemPathForStoragePath(storagePath)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, payload, { flag: "wx" })
}

async function readPayload(storagePath: string): Promise<Buffer> {
  if (testHookReadError) {
    const err = testHookReadError
    testHookReadError = null
    throw err
  }
  if (testHookTransientPaths.has(storagePath)) {
    throw new Error("forced round-trip failure")
  }
  if (testHookFailNextRead) {
    testHookFailNextRead = false
    throw new Error("forced round-trip failure")
  }
  const kind = resolveDocumentObjectBackendKind()
  if (storagePath.startsWith(S3_STORAGE_SCHEME)) {
    if (kind !== "s3") {
      throw new DocumentObjectConfigurationError(
        "document storage path uses s3:// but the active backend is not S3-compatible",
        VAULT_CODE.s3Setting
      )
    }
    return refuseEmptyObjectFile(await readS3Payload(storagePath))
  }
  if (documentObjectDeployedProduction()) {
    throw new DocumentObjectConfigurationError(
      "production document object reads require s3:// storage paths",
      VAULT_CODE.s3Unconfigured
    )
  }
  if (kind === "memory") {
    const payload = memoryObjects.get(storagePath)
    if (!payload) throw new Error(`document object not found: ${storagePath}`)
    return refuseEmptyObjectFile(payload)
  }
  return refuseEmptyObjectFile(await readFile(filesystemPathForStoragePath(storagePath)))
}

async function deleteDocumentObjectStrict(storagePath: string): Promise<void> {
  const kind = resolveDocumentObjectBackendKind()
  if (storagePath.startsWith(S3_STORAGE_SCHEME)) {
    await deleteS3Payload(storagePath, { strict: true })
    return
  }
  if (documentObjectDeployedProduction()) {
    throw new DocumentObjectConfigurationError(
      "production document object deletes require s3:// storage paths",
      VAULT_CODE.s3Unconfigured
    )
  }
  if (kind === "memory") {
    memoryObjects.delete(storagePath)
    return
  }
  if (testHookFailNextDelete) {
    testHookFailNextDelete = false
    throw new Error("delete blocked for test")
  }
  await unlink(filesystemPathForStoragePath(storagePath))
}

export async function deleteDocumentObject(storagePath: string): Promise<void> {
  const kind = resolveDocumentObjectBackendKind()
  if (storagePath.startsWith(S3_STORAGE_SCHEME)) {
    await deleteS3Payload(storagePath)
    return
  }
  if (documentObjectDeployedProduction()) {
    throw new DocumentObjectConfigurationError(
      "production document object deletes require s3:// storage paths",
      VAULT_CODE.s3Unconfigured
    )
  }
  if (kind === "memory") {
    memoryObjects.delete(storagePath)
    return
  }
  try {
    await unlink(filesystemPathForStoragePath(storagePath))
  } catch {
    // best-effort rollback
  }
}

export async function putImmutableDocumentObject(
  input: DocumentObjectPutInput
): Promise<DocumentObjectPutResult> {
  const objectVersion = 1
  // buildDocumentStoragePath validates the identity (path safety) first.
  const storagePath = buildDocumentStoragePath(input.firmId, input.docId, objectVersion)
  assertExpectedHash(input.store, input.firmId, input.bytes, input.contentHash)
  const payload = encryptPlaintext(input.bytes)
  await writePayload(storagePath, payload)
  try {
    const roundTrip = decryptDocumentObjectPayload(await readPayload(storagePath))
    assertExpectedHash(input.store, input.firmId, roundTrip, input.contentHash)
    if (!roundTrip.equals(input.bytes)) {
      throw new Error("document object round-trip verification failed")
    }
  } catch (err) {
    try {
      await deleteDocumentObjectStrict(storagePath)
    } catch (deleteErr) {
      console.error("[documentObjectStore] rollback delete failed:", deleteErr)
    }
    throw err
  }
  return {
    storagePath,
    objectVersion,
    byteSize: input.bytes.length,
    mimeType: input.mimeType,
  }
}

export async function getImmutableDocumentObject(
  store: SpineStore,
  firmId: string,
  storagePath: string,
  expectedContentHash: string
): Promise<Buffer> {
  const plaintext = decryptDocumentObjectPayload(await readPayload(storagePath))
  assertExpectedHash(store, firmId, plaintext, expectedContentHash)
  return plaintext
}

export async function backupDocumentObjectFile(storagePath: string, backupFilePath: string): Promise<void> {
  const payload = await readPayload(storagePath)
  await mkdir(path.dirname(path.resolve(backupFilePath)), { recursive: true })
  await writeFile(path.resolve(backupFilePath), payload)
}

export async function restoreDocumentObjectFile(
  storagePath: string,
  backupFilePath: string
): Promise<void> {
  const kind = resolveDocumentObjectBackendKind()
  // The path rules of readPayload and the deletes, checked before the backup is read or anything is
  // written: an s3:// path needs the S3 backend; any other path is refused in production and under the
  // S3 backend, so a restore never writes ciphertext to local disk that the next read would refuse.
  if (storagePath.startsWith(S3_STORAGE_SCHEME)) {
    if (kind !== "s3") {
      throw new DocumentObjectConfigurationError(
        "document storage path uses s3:// but the active backend is not S3-compatible",
        VAULT_CODE.s3Setting
      )
    }
  } else if (documentObjectDeployedProduction()) {
    throw new DocumentObjectConfigurationError(
      "production document object restores require s3:// storage paths",
      VAULT_CODE.s3Unconfigured
    )
  } else if (kind === "s3") {
    throw new DocumentObjectConfigurationError(
      "document object restores under the S3 backend require s3:// storage paths",
      VAULT_CODE.s3Setting
    )
  }
  const payload = await readFile(path.resolve(backupFilePath))
  if (kind === "s3") {
    await writeS3Payload(storagePath, payload)
    return
  }
  if (kind === "memory") {
    if (memoryObjects.has(storagePath)) {
      throw new Error("document object already exists (immutable)")
    }
    memoryObjects.set(storagePath, payload)
    return
  }
  const filePath = filesystemPathForStoragePath(storagePath)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, payload, { flag: "wx" })
}

export function resetDocumentObjectStoreForTests(): void {
  memoryObjects.clear()
  testHookFailNextRead = false
  testHookReadError = null
  testHookTransientPaths.clear()
  testHookFailNextDelete = false
  resetDocumentObjectS3ClientForTests()
}
