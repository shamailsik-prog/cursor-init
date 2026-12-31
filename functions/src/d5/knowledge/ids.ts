import { createHash } from "node:crypto"

export function knowledgeSourceId(firmId: string, nonce: string): string {
  return `kns_${createHash("sha256").update(`${firmId}\n${nonce}`).digest("hex").slice(0, 32)}`
}

export function knowledgeChunkId(sourceId: string, chunkIndex: number): string {
  const n = Number.isInteger(chunkIndex) && chunkIndex >= 0 ? chunkIndex : 0
  return `${sourceId}_${String(n).padStart(4, "0")}`
}

export function knowledgeTermId(firmId: string, term: string): string {
  return `knt_${createHash("sha256").update(`${firmId}\n${term}`).digest("hex").slice(0, 32)}`
}
