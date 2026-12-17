/**
 * Matter-scoped source material for Ghost Writer. Restricted rows above the
 * caller's clearance are never returned and never sent to a provider.
 */

import { FieldPath, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { HttpError } from "../../http/errors"
import type { Caller } from "../../p5/auth"
import { isKnownClassification, rankOf } from "../../p5/classification"
import { isSafeDocId } from "../../p5/common"
import { STATUTE_PINS } from "../../d5/types"
import type { CitationPin, GenerationSources, StatutePinSource, VaultSource } from "./types"

const MAX_VAULT = 10
const MAX_PINS = 20
const MAX_EXCERPT = 4_000
const MAX_FACTS = 20_000

const bad = (code: string) => new HttpError(400, code)

function withinClearance(raw: unknown, clearance: Classification): boolean {
  return isKnownClassification(raw) && rankOf(raw) <= rankOf(clearance)
}

export function parseCitationPins(value: unknown): CitationPin[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_PINS) throw bad("invalid_citation_pins")
  const out: CitationPin[] = []
  for (const row of value) {
    if (row === null || typeof row !== "object") throw bad("invalid_citation_pins")
    const citation = (row as { citation?: unknown }).citation
    const locator = (row as { locator?: unknown }).locator
    if (typeof citation !== "string" || citation.trim() === "" || citation.length > 200) throw bad("invalid_citation_pins")
    if (typeof locator !== "string" || locator.trim() === "" || locator.length > 200) throw bad("invalid_citation_pins")
    out.push({ citation: citation.trim(), locator: locator.trim() })
  }
  return out
}

export function parseIdList(value: unknown, code: string, cap: number): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > cap) throw new HttpError(400, code)
  const out: string[] = []
  for (const id of value) {
    if (!isSafeDocId(id)) throw new HttpError(400, code)
    out.push(id)
  }
  return out
}

export function parseFactsExtra(value: unknown): string {
  if (value === undefined) return ""
  if (typeof value !== "string" || value.length > MAX_FACTS) throw bad("invalid_facts")
  return value
}

async function partiesOf(firmId: string, matterId: string): Promise<string[]> {
  const snap = await adminDb().collection("matter_parties").where("firmId", "==", firmId).where("matterId", "==", matterId).get()
  const names = new Set<string>()
  for (const doc of snap.docs) {
    const name = doc.data().name
    if (typeof name === "string" && name.trim() !== "") names.add(name.trim())
  }
  return [...names]
}

async function statutePinsOf(
  caller: Caller,
  matterId: string,
  requested: string[],
  discover: boolean
): Promise<StatutePinSource[]> {
  if (requested.length === 0 && !discover) return []
  const snap = await adminDb().collection(STATUTE_PINS).where("firmId", "==", caller.firmId).where("matterId", "==", matterId).get()
  const allow = requested.length === 0 ? null : new Set(requested)
  const out: StatutePinSource[] = []
  for (const doc of snap.docs) {
    if (allow && !allow.has(doc.id)) continue
    const row = doc.data()
    if (!withinClearance(row.classification, caller.clearanceLevel)) continue
    if (typeof row.sectionId !== "string" || typeof row.statuteId !== "string" || typeof row.sectionNumber !== "string") continue
    const locator = typeof row.asAt === "string" && row.asAt !== "" ? `as at ${row.asAt}` : `section ${row.sectionNumber}`
    out.push({
      pinId: doc.id,
      sectionId: row.sectionId,
      statuteId: row.statuteId,
      sectionNumber: row.sectionNumber,
      locator,
      asAt: typeof row.asAt === "string" ? row.asAt : null,
    })
    if (out.length >= MAX_PINS) break
  }
  if (allow) {
    for (const id of allow) {
      if (!out.some((p) => p.pinId === id)) {
        const missing = snap.docs.find((d) => d.id === id)
        if (missing && !withinClearance(missing.data().classification, caller.clearanceLevel)) {
          throw new HttpError(403, "clearance")
        }
      }
    }
  }
  return out
}

async function vaultOf(caller: Caller, matterId: string, requested: string[], discover: boolean): Promise<VaultSource[]> {
  if (requested.length === 0 && !discover) return []
  const q = adminDb().collection("documents").where("firmId", "==", caller.firmId).where("matterId", "==", matterId).orderBy(FieldPath.documentId()).limit(MAX_VAULT + 1)
  const snap = await q.get()
  const allow = requested.length === 0 ? null : new Set(requested)
  const out: VaultSource[] = []
  for (const doc of snap.docs.slice(0, MAX_VAULT)) {
    if (allow && !allow.has(doc.id)) continue
    const row = doc.data()
    if (!withinClearance(row.classification, caller.clearanceLevel)) {
      if (allow?.has(doc.id)) throw new HttpError(403, "clearance")
      continue
    }
    const meta = (await adminDb().collection("document_vault_meta").doc(doc.id).get()).data()
    const title = typeof meta?.title === "string" ? meta.title : ""
    const filename = typeof meta?.filename === "string" ? meta.filename : ""
    out.push({
      documentId: doc.id,
      title,
      filename,
      classification: row.classification as Classification,
      excerpt: "",
    })
  }
  if (allow) {
    for (const id of allow) {
      if (out.some((d) => d.documentId === id)) continue
      const row = (await adminDb().collection("documents").doc(id).get()).data()
      if (!row || row.firmId !== caller.firmId || row.matterId !== matterId) throw new HttpError(404, "not_found")
      if (!withinClearance(row.classification, caller.clearanceLevel)) throw new HttpError(403, "clearance")
    }
  }
  return out
}

export async function loadSources(
  caller: Caller,
  matter: DocumentData,
  matterId: string,
  opts: {
    includeFacts: boolean
    factsExtra: string
    documentIds: string[]
    statutePinIds: string[]
    citationPins: CitationPin[]
    /** Discovery lists every accessible row. Generation treats an empty id list as selecting none. */
    discover: boolean
  }
): Promise<GenerationSources> {
  const [parties, statutePins, vault] = await Promise.all([
    partiesOf(caller.firmId, matterId),
    statutePinsOf(caller, matterId, opts.statutePinIds, opts.discover),
    vaultOf(caller, matterId, opts.documentIds, opts.discover),
  ])
  const factsTitle = opts.includeFacts && typeof matter.title === "string" ? matter.title : ""
  const extra = opts.factsExtra.trim().slice(0, MAX_EXCERPT)
  return {
    facts: {
      matterId,
      title: factsTitle,
      parties: opts.includeFacts ? parties : [],
      extra,
    },
    vault,
    statutePins,
    citationPins: opts.citationPins,
  }
}

export function sourceClassificationCeiling(matterLabel: Classification, sources: GenerationSources): Classification {
  let max = matterLabel
  for (const doc of sources.vault) {
    if (rankOf(doc.classification) > rankOf(max)) max = doc.classification
  }
  return max
}
