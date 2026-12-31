import { FieldValue, type DocumentData } from "firebase-admin/firestore"
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { knowledgeChunkId, knowledgeTermId } from "./ids"
import type { TextChunk } from "./chunk"
import {
  KNOWLEDGE_CHUNKS,
  KNOWLEDGE_TERMS,
  MAX_TERM_CHUNKS,
  type InjectionStatus,
  type KnowledgeScope,
  type SourceType,
} from "./types"

const BATCH = 400

export async function dropChunks(firmId: string, chunkIds: readonly string[]): Promise<void> {
  const db = adminDb()
  for (let i = 0; i < chunkIds.length; i += BATCH) {
    const slice = chunkIds.slice(i, i + BATCH)
    const snaps = await db.getAll(...slice.map((id) => db.collection(KNOWLEDGE_CHUNKS).doc(id)))
    const batch = db.batch()
    const terms = new Map<string, string[]>()
    for (const snap of snaps) {
      const row = snap.data()
      if (!row || row.firmId !== firmId) continue
      batch.delete(snap.ref)
      const keywords = Array.isArray(row.keywords) ? row.keywords : []
      for (const raw of keywords) {
        if (typeof raw !== "string" || raw === "") continue
        const list = terms.get(raw) ?? []
        list.push(snap.id)
        terms.set(raw, list)
      }
    }
    await batch.commit()
    for (const [term, ids] of terms) {
      await dropTermChunks(firmId, term, ids)
    }
  }
}

async function dropTermChunks(firmId: string, term: string, chunkIds: readonly string[]): Promise<void> {
  const ref = adminDb().collection(KNOWLEDGE_TERMS).doc(knowledgeTermId(firmId, term))
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const row = snap.data()
    if (!row || row.firmId !== firmId) return
    const kept = Array.isArray(row.chunkIds)
      ? row.chunkIds.filter((id: unknown) => typeof id === "string" && !chunkIds.includes(id))
      : []
    if (kept.length === 0) tx.delete(ref)
    else tx.update(ref, { chunkIds: kept })
  })
}

export async function writeChunks(input: {
  firmId: string
  sourceId: string
  title: string
  sourceType: SourceType
  classification: Classification
  scope: KnowledgeScope
  matterId: string | null
  chunks: readonly TextChunk[]
}): Promise<string[]> {
  const db = adminDb()
  const ids: string[] = []
  const byTerm = new Map<string, string[]>()
  for (let i = 0; i < input.chunks.length; i += BATCH) {
    const slice = input.chunks.slice(i, i + BATCH)
    const batch = db.batch()
    for (const chunk of slice) {
      const id = knowledgeChunkId(input.sourceId, chunk.index)
      ids.push(id)
      batch.set(db.collection(KNOWLEDGE_CHUNKS).doc(id), {
        firmId: input.firmId,
        sourceId: input.sourceId,
        chunkIndex: chunk.index,
        text: chunk.text,
        keywords: chunk.keywords,
        classification: input.classification,
        scope: input.scope,
        matterId: input.matterId,
        sourceType: input.sourceType,
        title: input.title,
        createdAt: FieldValue.serverTimestamp(),
      })
      for (const term of chunk.keywords) {
        const list = byTerm.get(term) ?? []
        list.push(id)
        byTerm.set(term, list)
      }
    }
    await batch.commit()
  }
  for (const [term, chunkIds] of byTerm) {
    await mergeTerm(input.firmId, term, chunkIds)
  }
  return ids
}

async function mergeTerm(firmId: string, term: string, chunkIds: readonly string[]): Promise<void> {
  const ref = adminDb().collection(KNOWLEDGE_TERMS).doc(knowledgeTermId(firmId, term))
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const prior = snap.data()
    const existing = Array.isArray(prior?.chunkIds) ? prior.chunkIds.filter((id: unknown): id is string => typeof id === "string") : []
    const seen = new Set(existing)
    const next = [...existing]
    for (const id of chunkIds) {
      if (seen.has(id)) continue
      if (next.length >= MAX_TERM_CHUNKS) break
      seen.add(id)
      next.push(id)
    }
    tx.set(ref, { firmId, term, chunkIds: next, createdAt: prior?.createdAt ?? FieldValue.serverTimestamp() }, { merge: true })
  })
}

export function sourcePatch(
  chunkIds: string[],
  status: InjectionStatus,
  error: string | null,
  classification: Classification
): DocumentData {
  return {
    chunkIds,
    chunkCount: chunkIds.length,
    status,
    error,
    classification,
    updatedAt: FieldValue.serverTimestamp(),
  }
}

