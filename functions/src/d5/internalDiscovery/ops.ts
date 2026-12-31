/**
 * Module 32 — Internal Precedent Discovery (360° Deep Internal Discovery).
 * Deterministic keyword search over firm artefacts. No embeddings. No new storage.
 */
import type { FirmOperation } from "../../p5/common"
import { searchInternalHandler } from "./search"
import { getSimilarMattersHandler } from "./similar"
import { reuseArtifactHandler } from "./reuse"

export const searchInternalOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: searchInternalHandler,
}

export const getSimilarMattersOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: getSimilarMattersHandler,
}

export const reuseArtifactOp: FirmOperation = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "internal_discovery",
  run: reuseArtifactHandler,
}