/**
 * Module 32 — Internal Precedent Discovery (360° Deep Internal Discovery).
 * Deterministic keyword search over firm artefacts. No embeddings. No new storage.
 */
import type { FirmOperation } from "../../p5/common"
import { searchInternalHandler } from "./search"
import { getSimilarMattersHandler } from "./similar"
import { reuseArtifactHandler } from "./reuse"
import type { InternalHit, ReuseResult, SimilarMatter } from "./types"

export const searchInternalOp: FirmOperation<{
  mode: string
  targetMatterId: string
  query: string
  terms: string[]
  items: InternalHit[]
  truncated: boolean
  scanned: number
  reviewBanner: string
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: searchInternalHandler,
}

export const getSimilarMattersOp: FirmOperation<{
  mode: string
  targetMatterId: string
  query: string
  items: SimilarMatter[]
}> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: getSimilarMattersHandler,
}

export const reuseArtifactOp: FirmOperation<ReuseResult> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: async (session, data, audit) => reuseArtifactHandler(session, data, audit),
}