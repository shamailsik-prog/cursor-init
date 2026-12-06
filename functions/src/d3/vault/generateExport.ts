import { FieldPath, type QueryDocumentSnapshot } from "firebase-admin/firestore"
import { isClassification, type Classification } from "@/platform/p1/types"
import {
  exportMatterFromStored,
  highestIncludedClassification,
  matterExportRoleAllowed,
  parseMatterExportRequest,
  readExportPackage,
  renderMatterExport,
  selectExportDocuments,
  type MatterExportBody,
  type MatterExportPackage,
} from "@/platform/d1/matterExport"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import type { CallAudit, Data, FirmOperation } from "../../p5/common"
import { checkPermission } from "../../p5/permission"

/**
 * E2E-API-004: POST /api/d3/vault/generateExport.
 * Permission is the shared `matter.read` gate, then a role cut that keeps an intern out.
 * The allow row is staged inside a transaction (audit F09). The route is rebuild, so that
 * transaction does not write an effect marker. Reads stay outside it.
 */

const PAGE = 100
const SCAN_MAX = 2000

function refuse(status: number, code: string): never {
  throw new HttpError(status, code)
}

async function stampKnownMatter(caller: Caller, matterId: string, audit: CallAudit): Promise<void> {
  const data = (await adminDb().collection("matters").doc(matterId).get()).data()
  if (!data || data.firmId !== caller.firmId || !isClassification(data.classification)) return
  audit.classification = data.classification
  audit.counts = { documents: 0, matters: 1 }
}

async function gateMatterRead(caller: Caller, matterId: string, audit: CallAudit): Promise<void> {
  const decision = await checkPermission(caller, "matter.read", matterId)
  if (decision.allow) return
  if (decision.reason === "audit_unavailable") refuse(503, "audit_unavailable")
  if (decision.reason === "cross-firm") refuse(404, "not_found")
  await stampKnownMatter(caller, matterId, audit)
  refuse(403, decision.reason.replaceAll("-", "_"))
}

async function loadDocumentRows(firmId: string, matterId: string): Promise<{ id: string; data: unknown }[]> {
  const rows: { id: string; data: unknown }[] = []
  let cursor: QueryDocumentSnapshot | undefined
  for (;;) {
    let query = adminDb()
      .collection("documents")
      .where("firmId", "==", firmId)
      .where("matterId", "==", matterId)
      .orderBy(FieldPath.documentId())
      .limit(PAGE)
    if (cursor !== undefined) query = query.startAfter(cursor)
    const snap = await query.get()
    for (const doc of snap.docs) rows.push({ id: doc.id, data: doc.data() })
    if (rows.length > SCAN_MAX) refuse(409, "export_limit")
    if (snap.size < PAGE) return rows
    cursor = snap.docs[snap.docs.length - 1]
  }
}

export const generateExportOp: FirmOperation<MatterExportBody> = {
  auth: "firm",
  kind: "general",
  action: "matter.export",
  target: "matters",
  run: async ({ caller }, data: Data, audit) => {
    audit.firmId = caller.firmId
    const parsed = parseMatterExportRequest(data)
    if (!parsed.ok) refuse(parsed.status, parsed.code)
    audit.target = `matters/${parsed.matterId}`
    audit.exportKind = parsed.kind
    audit.counts = { documents: 0, matters: 0 }
    await gateMatterRead(caller, parsed.matterId, audit)

    const stored = (await adminDb().collection("matters").doc(parsed.matterId).get()).data()
    if (!stored || stored.firmId !== caller.firmId) refuse(404, "not_found")
    const matter = exportMatterFromStored(parsed.matterId, stored)
    if (!matter) refuse(409, "matter_malformed")
    audit.classification = matter.classification
    audit.counts = { documents: 0, matters: 1 }
    if (!matterExportRoleAllowed(caller.role)) refuse(403, "role_not_permitted")

    let filingPackage: MatterExportPackage | null = null
    if (parsed.kind === "package" && parsed.packageId !== null) {
      const snap = await adminDb().collection("filing_packages").doc(parsed.packageId).get()
      const read = readExportPackage(parsed.packageId, snap.exists ? snap.data() : null, {
        firmId: caller.firmId,
        matterId: parsed.matterId,
        clearance: caller.clearanceLevel,
      })
      if (!read.ok) refuse(read.status, read.code)
      filingPackage = read.filingPackage
    }

    const scope = { firmId: caller.firmId, matterId: parsed.matterId, clearance: caller.clearanceLevel as Classification }
    const selected = selectExportDocuments(await loadDocumentRows(caller.firmId, parsed.matterId), scope)
    if (!selected.ok) refuse(selected.status, selected.code)

    audit.classification = highestIncludedClassification([
      matter.classification,
      ...selected.documents.map((item) => item.classification),
      ...(filingPackage ? [filingPackage.classification] : []),
    ])
    audit.counts = { documents: selected.documents.length, matters: 1 }
    const body = renderMatterExport({
      kind: parsed.kind,
      matter,
      documents: selected.documents,
      filingPackage,
    })
    await adminDb().runTransaction(async (tx) => {
      await audit.stage(tx, "allow", "ok")
    })
    audit.committed()
    return body
  },
}
