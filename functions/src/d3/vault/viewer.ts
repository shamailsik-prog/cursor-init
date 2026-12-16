import { createHash } from "node:crypto"
import { FieldPath, FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { docxPlainText } from "@/platform/d3/docxText"
import { inspectDocx } from "@/platform/d3/docxText"
import { isRetiredDocumentRow } from "@/platform/d1/matterExport"
import {
  acceptedVaultVersion,
  classifyVaultBytes,
  clearedForLabel,
  inlineVersionFits,
  nextVersionNumber,
  parseVaultLabels,
  safeContentType,
  shareDocId,
  VAULT_SERVER_AUTHORITY,
  versionDocId,
  versionStorageId,
  viewerKind,
  type ViewerKind,
} from "@/platform/d3/vaultModel"
import {
  DocumentObjectConfigurationError,
  buildDocumentStoragePath,
  getImmutableDocumentObject,
  putImmutableDocumentObject,
} from "@/platform/documents/documentObjectStore"
import { base64DecodedLength, maxUploadBytes } from "@/platform/http/validation"
import { newStore } from "@/platform/spine/store"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId, type Data, type FirmOperation } from "../../p5/common"
import { checkPermission } from "../../p5/permission"

/**
 * L3.8 / Module 7 vault, on the existing D3-1 router.
 * The original `documents/{id}` row and its object are never updated.
 * A saved edit is a new content-addressed object plus a `document_versions` row.
 * Labels and firm-internal shares live beside the original.
 * Licensed Office-for-the-web / WOPI and Google Docs sync are not this slice.
 */

const VAULT_ROLES = new Set(["partner", "associate", "clerk"])
const VAULT_ROLE_RANK: Record<string, number> = { clerk: 1, associate: 2, partner: 3 }
const LIST_CAP = 100
const VERSION_PAGE = 50
const HISTORY_PAGE = 40
const PREVIEW_BYTES = 2_000_000
const hashStore = newStore()

const badBody = () => new HttpError(400, "invalid_body")
const badQuery = () => new HttpError(400, "invalid_query")

type VaultDoc = {
  id: string
  firmId: string
  matterId: string
  classification: Classification
  contentHash: string
  storagePath: string
  byteSize: number
  mimeType: string
  uploadedBy: string
  bytesAvailable: boolean
}

function contentHash(firmId: string, bytes: Buffer): string {
  return createHash("sha256").update(firmId).update(bytes).digest("hex")
}

function millis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    const n = value.toMillis()
    return typeof n === "number" ? n : null
  }
  return null
}

function parseId(value: unknown, error: HttpError): string {
  if (!isSafeDocId(value)) throw error
  return value
}

function parseVersionCursor(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1) throw badQuery()
  return n
}

function parseHistoryCursor(value: unknown): { at: number; id: string } | null {
  if (value === undefined || value === null || value === "") return null
  if (typeof value !== "string") throw badQuery()
  const match = /^(\d{1,16})_([A-Za-z0-9]{1,128})$/.exec(value)
  if (!match || !isSafeDocId(match[2])) throw badQuery()
  return { at: Number(match[1]), id: match[2] }
}

function parseExpectedVersion(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1) throw badBody()
  return n
}

async function requireVaultMatter(caller: Caller, matterId: string): Promise<Classification> {
  const decision = await checkPermission(caller, "matter.read", matterId)
  if (!decision.allow) {
    if (decision.reason === "audit_unavailable" || decision.reason === "store-unavailable") {
      throw new HttpError(503, "audit_unavailable")
    }
    if (decision.reason === "matter-deleted") throw new HttpError(404, "not_found")
    // Missing, another firm, not a member, and above the caller's clearance are the same answer.
    if (
      decision.reason === "cross-firm" ||
      decision.reason === "clearance" ||
      decision.reason === "not-member"
    ) {
      throw new HttpError(404, "not_found")
    }
    throw new HttpError(403, decision.reason.replaceAll("-", "_"))
  }
  const matter = (await adminDb().collection("matters").doc(matterId).get()).data()
  const label = matter?.classification
  if (!isKnownClassification(label) || matter?.firmId !== caller.firmId) throw new HttpError(404, "not_found")
  if (rankOf(caller.clearanceLevel) < rankOf(label)) throw new HttpError(404, "not_found")
  return label
}

function requireVaultRole(caller: Caller): void {
  if (!VAULT_ROLES.has(caller.role)) throw new HttpError(403, "role_not_permitted")
}

function readDoc(id: string, data: DocumentData | undefined, firmId: string): VaultDoc | null {
  if (!data || data.firmId !== firmId || isRetiredDocumentRow(data)) return null
  if (typeof data.matterId !== "string" || !isSafeDocId(data.matterId)) return null
  if (!isKnownClassification(data.classification)) return null
  const contentHashValue = typeof data.contentHash === "string" ? data.contentHash : ""
  const storagePath = typeof data.storagePath === "string" ? data.storagePath : ""
  const byteSize = typeof data.byteSize === "number" && Number.isFinite(data.byteSize) ? data.byteSize : 0
  const mimeType = typeof data.mimeType === "string" ? safeContentType(data.mimeType) : "application/octet-stream"
  const uploadedBy = typeof data.uploadedBy === "string" ? data.uploadedBy : ""
  const bytesAvailable = data.objectBytesStatus !== "missing" && storagePath !== "" && contentHashValue !== ""
  return {
    id,
    firmId,
    matterId: data.matterId,
    classification: data.classification,
    contentHash: contentHashValue,
    storagePath,
    byteSize,
    mimeType,
    uploadedBy,
    bytesAvailable,
  }
}

async function loadDoc(caller: Caller, documentId: string): Promise<{ doc: VaultDoc; matterLabel: Classification }> {
  const snap = await adminDb().collection("documents").doc(documentId).get()
  const doc = readDoc(documentId, snap.data(), caller.firmId)
  if (!doc) throw new HttpError(404, "not_found")
  if (rankOf(caller.clearanceLevel) < rankOf(doc.classification)) throw new HttpError(404, "not_found")
  const matterLabel = await requireVaultMatter(caller, doc.matterId)
  return { doc, matterLabel }
}

function publicDoc(doc: VaultDoc): Record<string, unknown> {
  return {
    documentId: doc.id,
    matterId: doc.matterId,
    classification: doc.classification,
    mimeType: doc.mimeType,
    byteSize: doc.byteSize,
    contentHash: doc.contentHash,
    uploadedBy: doc.uploadedBy,
    bytesAvailable: doc.bytesAvailable,
    viewerKind: viewerKind(doc.mimeType),
  }
}

async function readMeta(
  documentId: string,
  firmId: string,
  clearance: string,
  docLabel: Classification
): Promise<Record<string, unknown>> {
  const data = (await adminDb().collection("document_vault_meta").doc(documentId).get()).data()
  // The copied label on the row is not the clearance. A raise on the document hides the title.
  if (!data || data.firmId !== firmId || !clearedForLabel(clearance, docLabel)) {
    return { title: "", filename: "", labels: [] }
  }
  const labels = Array.isArray(data.labels) ? data.labels.filter((label) => typeof label === "string") : []
  return {
    title: typeof data.title === "string" ? data.title : "",
    filename: typeof data.filename === "string" ? data.filename : "",
    labels,
  }
}

function versionRow(doc: VaultDoc, data: DocumentData): Record<string, unknown> | null {
  if (!acceptedVaultVersion(data, doc.firmId, doc.matterId) || typeof data.version !== "number") return null
  return {
    version: data.version,
    versionId: versionDocId(doc.id, Number(data.version)),
    mimeType: typeof data.mimeType === "string" ? safeContentType(data.mimeType) : "application/octet-stream",
    byteSize: typeof data.byteSize === "number" ? data.byteSize : 0,
    contentHash: typeof data.contentHash === "string" ? data.contentHash : "",
    kind: data.kind === "annotation" ? "annotation" : "edit",
    note: typeof data.note === "string" ? data.note : "",
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdAt: millis(data.createdAt),
  }
}

async function listVersions(
  doc: VaultDoc,
  clearance: string,
  cursor: number | null
): Promise<{ items: Record<string, unknown>[]; next: number | null }> {
  let query = adminDb()
    .collection("document_versions")
    .where("documentId", "==", doc.id)
    .where("vaultAuthority", "==", VAULT_SERVER_AUTHORITY)
    .orderBy("version", "desc")
    .limit(VERSION_PAGE + 1)
  if (cursor !== null) query = query.startAfter(cursor)
  const snap = await query.get()
  const page = snap.docs.slice(0, VERSION_PAGE)
  const items = page.flatMap((row) => {
    const data = row.data()
    if (!clearedForLabel(clearance, data.classification)) return []
    const item = versionRow(doc, data)
    return item ? [item] : []
  })
  const tail = page[page.length - 1]?.data()?.version
  const next = snap.size > VERSION_PAGE && typeof tail === "number" ? tail : null
  if (cursor !== null) return { items, next }
  return {
    items: [
      {
        version: 1,
        versionId: null,
        mimeType: doc.mimeType,
        byteSize: doc.byteSize,
        contentHash: doc.contentHash,
        kind: "original",
        note: "",
        createdBy: doc.uploadedBy,
        createdAt: null,
      },
      ...items,
    ],
    next,
  }
}

async function listShares(
  documentId: string,
  firmId: string,
  clearance: string,
  docLabel: Classification
): Promise<Record<string, unknown>[]> {
  const snap = await adminDb().collection("document_shares").where("documentId", "==", documentId).limit(40).get()
  return snap.docs
    .map((row) => row.data())
    .filter((data) => data.firmId === firmId && clearedForLabel(clearance, docLabel))
    .map((data) => ({
      granteeId: typeof data.granteeId === "string" ? data.granteeId : "",
      grantedBy: typeof data.grantedBy === "string" ? data.grantedBy : "",
      createdAt: millis(data.createdAt),
    }))
}

async function listHistory(
  documentId: string,
  firmId: string,
  clearance: string,
  cursor: { at: number; id: string } | null
): Promise<{ items: Record<string, unknown>[]; next: string | null }> {
  let query = adminDb()
    .collection("audit_log")
    .where("target", "==", `documents/${documentId}`)
    .orderBy("occurredAt", "desc")
    .orderBy(FieldPath.documentId(), "desc")
    .limit(HISTORY_PAGE + 1)
  if (cursor) query = query.startAfter(Timestamp.fromMillis(cursor.at), cursor.id)
  const snap = await query.get()
  const page = snap.docs.slice(0, HISTORY_PAGE)
  const items = page.flatMap((row) => {
    const data = row.data()
    if (data.firmId !== firmId || typeof data.action !== "string" || !data.action.startsWith("vault.")) return []
    if (!clearedForLabel(clearance, data.classification)) return []
    return [
      {
        action: data.action,
        actorId: typeof data.actorId === "string" ? data.actorId : "",
        decision: data.decision === "deny" ? "deny" : "allow",
        reason: typeof data.reason === "string" ? data.reason : "",
        occurredAt: millis(data.occurredAt),
      },
    ]
  })
  const last = page[page.length - 1]
  const at = last ? millis(last.data().occurredAt) : null
  const next = snap.size > HISTORY_PAGE && last && at !== null ? `${at}_${last.id}` : null
  return { items, next }
}

async function textPreview(doc: VaultDoc): Promise<string | null> {
  const kind = viewerKind(doc.mimeType)
  if (!doc.bytesAvailable || doc.byteSize > PREVIEW_BYTES) return null
  if (kind !== "docx" && kind !== "text") return null
  try {
    const bytes = await getImmutableDocumentObject(hashStore, doc.firmId, doc.storagePath, doc.contentHash)
    if (kind === "docx") return docxPlainText(bytes)
    const text = bytes.toString("utf8")
    return text.length > 20_000 ? text.slice(0, 20_000) : text
  } catch {
    return null
  }
}

export const listMatterDocumentsOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.list",
  target: "matters",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const matterId = parseId(data.matterId, badQuery())
    audit.target = `matters/${matterId}`
    requireVaultRole(caller)
    await requireVaultMatter(caller, matterId)
    const snap = await adminDb()
      .collection("documents")
      .where("firmId", "==", caller.firmId)
      .where("matterId", "==", matterId)
      .orderBy(FieldPath.documentId())
      .limit(LIST_CAP + 1)
      .get()
    const truncated = snap.size > LIST_CAP
    const items = []
    for (const row of snap.docs.slice(0, LIST_CAP)) {
      const doc = readDoc(row.id, row.data(), caller.firmId)
      if (!doc || rankOf(caller.clearanceLevel) < rankOf(doc.classification)) continue
      const meta = await readMeta(doc.id, caller.firmId, caller.clearanceLevel, doc.classification)
      items.push({ ...publicDoc(doc), ...meta })
    }
    await audit.allow()
    return { matterId, items, truncated }
  },
}

export const getVaultRecordOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.view",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badQuery())
    audit.target = `documents/${documentId}`
    requireVaultRole(caller)
    const versionsCursor = parseVersionCursor(data.versionsCursor)
    const historyCursor = parseHistoryCursor(data.historyCursor)
    const { doc } = await loadDoc(caller, documentId)
    audit.classification = doc.classification
    const head = (await adminDb().collection("document_vault_heads").doc(doc.id).get()).data()
    const latestVersion = head && head.firmId === doc.firmId && typeof head.latest === "number" ? head.latest : 1
    const historyPromise =
      caller.role === "partner"
        ? listHistory(doc.id, caller.firmId, caller.clearanceLevel, historyCursor)
        : Promise.resolve({ items: [] as Record<string, unknown>[], next: null as string | null })
    const [meta, versions, shares, history, preview] = await Promise.all([
      readMeta(doc.id, caller.firmId, caller.clearanceLevel, doc.classification),
      listVersions(doc, caller.clearanceLevel, versionsCursor),
      listShares(doc.id, caller.firmId, caller.clearanceLevel, doc.classification),
      historyPromise,
      textPreview(doc),
    ])
    await audit.allow()
    const kind: ViewerKind = viewerKind(doc.mimeType)
    return {
      document: publicDoc(doc),
      ...meta,
      versions: versions.items,
      versionsCursor: versions.next,
      latestVersion,
      shares,
      history: history.items,
      historyCursor: history.next,
      viewerKind: kind,
      textPreview: preview,
      stream: { path: "/api/d1/documents", query: { docId: doc.id, stream: "true" } },
    }
  },
}

function decodeUpload(value: unknown): Buffer {
  if (typeof value !== "string") throw badBody()
  const compact = value.replace(/\s/g, "")
  if (compact.length === 0 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) throw badBody()
  if (base64DecodedLength(compact) > maxUploadBytes()) throw new HttpError(413, "payload_too_large")
  const bytes = Buffer.from(compact, "base64")
  if (bytes.length === 0) throw badBody()
  if (bytes.length > maxUploadBytes()) throw new HttpError(413, "payload_too_large")
  return bytes
}

const INLINE_VERSION = "inline"

function isVaultConfigurationError(err: unknown): boolean {
  return (
    err instanceof DocumentObjectConfigurationError ||
    (err instanceof Error && err.name === "DocumentObjectConfigurationError")
  )
}

async function storeVersionObject(
  firmId: string,
  matterId: string,
  bytes: Buffer,
  mimeType: string
): Promise<{ storagePath: string; hash: string; inlineBase64?: string }> {
  const hash = contentHash(firmId, bytes)
  const objectId = versionStorageId(matterId, hash)
  // The deployed bundle folds NODE_ENV to production, so resolving a storage path throws
  // before put. That throw has to be inside this try: the emulator has no S3 bucket.
  try {
    const stored = await putImmutableDocumentObject({
      store: hashStore,
      firmId,
      docId: objectId,
      bytes,
      contentHash: hash,
      mimeType,
    })
    return { storagePath: stored.storagePath, hash }
  } catch (err) {
    if (err instanceof Error && err.message === "document object already exists (immutable)") {
      const storagePath = buildDocumentStoragePath(firmId, objectId, 1)
      const existing = await getImmutableDocumentObject(hashStore, firmId, storagePath, hash)
      if (!existing.equals(bytes)) throw new HttpError(409, "conflict")
      return { storagePath, hash }
    }
    // Production (no FUNCTIONS_EMULATOR) still refuses rather than writing the bytes beside the object store.
    if (isVaultConfigurationError(err) && process.env.FUNCTIONS_EMULATOR === "true") {
      if (!inlineVersionFits(bytes.length)) throw new HttpError(413, "payload_too_large")
      return { storagePath: INLINE_VERSION, hash, inlineBase64: bytes.toString("base64") }
    }
    if (isVaultConfigurationError(err)) throw new HttpError(503, "vault_unconfigured")
    throw err
  }
}

export const saveVersionOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.version",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    const expectedVersion = parseExpectedVersion(data.expectedVersion)
    audit.target = `documents/${documentId}`
    requireVaultRole(caller)
    const bytes = decodeUpload(data.contentBase64)
    if (inspectDocx(bytes) === "bomb") throw new HttpError(413, "payload_too_large")
    const mimeType = classifyVaultBytes(bytes)
    if (!mimeType) throw badBody()
    const kind = data.kind === "annotation" ? "annotation" : data.kind === undefined || data.kind === "edit" ? "edit" : null
    if (!kind) throw badBody()
    const note = typeof data.note === "string" ? data.note.trim() : ""
    if (note.length > 200 || /[\u0000-\u001f]/.test(note)) throw badBody()
    const { doc } = await loadDoc(caller, documentId)
    audit.classification = doc.classification
    const stored = await storeVersionObject(caller.firmId, doc.matterId, bytes, mimeType)
    const saved = await adminDb().runTransaction(async (tx) => {
      const headRef = adminDb().collection("document_vault_heads").doc(documentId)
      const head = await tx.get(headRef)
      const previous = head.exists && head.data()?.firmId === caller.firmId ? head.data()?.latest : null
      const current = typeof previous === "number" ? previous : 1
      if (expectedVersion !== current) throw new HttpError(409, "conflict")
      const version = nextVersionNumber(typeof previous === "number" ? previous : null)
      const versionId = versionDocId(documentId, version)
      if (!isSafeDocId(versionId)) throw badBody()
      const versionRef = adminDb().collection("document_versions").doc(versionId)
      const existing = await tx.get(versionRef)
      const forged = existing.exists && existing.data()?.vaultAuthority !== VAULT_SERVER_AUTHORITY
      if (existing.exists && !forged) throw new HttpError(409, "conflict")
      const versionRow = {
        firmId: caller.firmId,
        documentId,
        matterId: doc.matterId,
        classification: doc.classification,
        vaultAuthority: VAULT_SERVER_AUTHORITY,
        version,
        storagePath: stored.storagePath,
        ...(stored.inlineBase64 ? { contentBase64: stored.inlineBase64 } : {}),
        contentHash: stored.hash,
        byteSize: bytes.length,
        mimeType,
        kind,
        note,
        createdBy: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
      }
      if (forged) tx.set(versionRef, versionRow)
      else tx.create(versionRef, versionRow)
      const headRow = {
        firmId: caller.firmId,
        documentId,
        matterId: doc.matterId,
        classification: doc.classification,
        latest: version,
        updatedAt: FieldValue.serverTimestamp(),
      }
      if (head.exists) tx.update(headRef, headRow)
      else tx.create(headRef, headRow)
      await audit.stage(tx, "allow", forged ? "squatter-overwrite" : "ok")
      return { version, versionId }
    })
    audit.committed()
    return {
      saved: true,
      documentId,
      version: saved.version,
      versionId: saved.versionId,
      contentHash: stored.hash,
      mimeType,
      byteSize: bytes.length,
    }
  },
}

async function granteeMayReceive(caller: Caller, doc: VaultDoc, granteeId: string, matterLabel: Classification): Promise<void> {
  if (granteeId === caller.uid) throw badBody()
  const user = (await adminDb().collection("users").doc(granteeId).get()).data()
  if (!user || user.firmId !== caller.firmId || user.active === false) throw new HttpError(404, "not_found")
  if (!VAULT_ROLES.has(String(user.role))) throw new HttpError(403, "role_not_permitted")
  if (!isKnownClassification(user.clearanceLevel)) throw new HttpError(404, "not_found")
  if (rankOf(user.clearanceLevel) < rankOf(doc.classification) || rankOf(user.clearanceLevel) < rankOf(matterLabel)) {
    throw new HttpError(404, "not_found")
  }
  const memberId = `${doc.matterId}_${granteeId}`
  const member = (await adminDb().collection("matter_members").doc(memberId).get()).data()
  if (!member || member.firmId !== caller.firmId) throw new HttpError(404, "not_found")
}

export const shareDocumentOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.share",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    const granteeId = parseId(data.granteeId, badBody())
    audit.target = `documents/${documentId}`
    requireVaultRole(caller)
    const { doc, matterLabel } = await loadDoc(caller, documentId)
    audit.classification = doc.classification
    await granteeMayReceive(caller, doc, granteeId, matterLabel)
    const shareId = shareDocId(documentId, granteeId)
    if (!isSafeDocId(shareId)) throw badBody()
    await adminDb().runTransaction(async (tx) => {
      const ref = adminDb().collection("document_shares").doc(shareId)
      const existing = await tx.get(ref)
      if (!existing.exists) {
        tx.create(ref, {
          firmId: caller.firmId,
          documentId,
          matterId: doc.matterId,
          classification: doc.classification,
          granteeId,
          grantedBy: caller.uid,
          createdAt: FieldValue.serverTimestamp(),
        })
      }
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { shared: true, documentId, shareId, granteeId }
  },
}

export const revokeShareOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.revoke",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    const granteeId = parseId(data.granteeId, badBody())
    audit.target = `documents/${documentId}`
    requireVaultRole(caller)
    const { doc } = await loadDoc(caller, documentId)
    audit.classification = doc.classification
    const shareId = shareDocId(documentId, granteeId)
    if (!isSafeDocId(shareId)) throw badBody()
    await adminDb().runTransaction(async (tx) => {
      const ref = adminDb().collection("document_shares").doc(shareId)
      const existing = await tx.get(ref)
      const row = existing.data()
      if (!existing.exists || row?.firmId !== caller.firmId || row?.matterId !== doc.matterId) {
        throw new HttpError(404, "not_found")
      }
      const grantorId = typeof row.grantedBy === "string" ? row.grantedBy : ""
      const grantor = grantorId ? (await tx.get(adminDb().collection("users").doc(grantorId))).data() : undefined
      const membership = grantorId
        ? (await tx.get(adminDb().collection("matter_members").doc(`${doc.matterId}_${grantorId}`))).data()
        : undefined
      const grantorRank = VAULT_ROLE_RANK[String(grantor?.role)]
      const callerRank = VAULT_ROLE_RANK[caller.role] ?? 0
      const grantorStillOnMatter =
        Boolean(grantor) &&
        grantor?.firmId === caller.firmId &&
        Boolean(membership) &&
        membership?.firmId === caller.firmId &&
        membership?.matterId === doc.matterId
      // A departed grantor (user row or matter membership gone) must not freeze the share. A partner may take it down.
      if (!grantorStillOnMatter) {
        if (caller.role !== "partner") throw new HttpError(403, "role_not_permitted")
      } else if (grantorRank === undefined || callerRank < grantorRank) {
        throw new HttpError(403, "role_not_permitted")
      }
      tx.delete(ref)
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { revoked: true, documentId, granteeId }
  },
}

export const setDocumentLabelsOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "vault.label",
  target: "documents",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const documentId = parseId(data.documentId, badBody())
    audit.target = `documents/${documentId}`
    requireVaultRole(caller)
    const parsed = parseVaultLabels({ labels: data.labels, title: data.title, filename: data.filename })
    if (!parsed.ok) throw badBody()
    const { doc } = await loadDoc(caller, documentId)
    audit.classification = doc.classification
    await adminDb().runTransaction(async (tx: Transaction) => {
      tx.set(adminDb().collection("document_vault_meta").doc(documentId), {
        firmId: caller.firmId,
        documentId,
        matterId: doc.matterId,
        classification: doc.classification,
        labels: parsed.labels,
        title: parsed.title,
        filename: parsed.filename,
        updatedBy: caller.uid,
        updatedAt: FieldValue.serverTimestamp(),
      })
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return { labelled: true, documentId, labels: parsed.labels, title: parsed.title, filename: parsed.filename }
  },
}
