/**
 * Module 15 — Style Learner (spec §15). Deterministic firm/partner style profiles from approved drafts.
 * Server-only writes. No provider calls on the ingest path.
 */
import type { FirmOperation } from "../../p5/common"

const notImplemented = async (): Promise<never> => {
  const { HttpError } = await import("../../http/errors")
  throw new HttpError(501, "not_implemented")
}

export const ingestStyleCorpusOp: FirmOperation = {
  kind: "general",
  name: "ingestStyleCorpus",
  handler: notImplemented,
}

export const getStyleProfileOp: FirmOperation = {
  kind: "general",
  name: "getStyleProfile",
  handler: notImplemented,
}

export const recordDraftFeedbackOp: FirmOperation = {
  kind: "general",
  name: "recordDraftFeedback",
  handler: notImplemented,
}