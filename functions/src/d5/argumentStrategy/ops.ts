/**
 * L11.2 Argument Strategist HTTP operations.
 * Skeleton: routes are registered in a later commit. Advisory and download only.
 */

import { HttpError } from "../../http/errors"
import type { FirmOperation } from "../../p5/common"

const notReady = () => new HttpError(503, "unavailable")

export const listStrategyInputsOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async () => {
    throw notReady()
  },
}

export const buildStrategyOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async () => {
    throw notReady()
  },
}

export const exportStrategyOp: FirmOperation<Record<string, unknown>> = {
  auth: "firm",
  kind: "general",
  action: "research",
  target: "research",
  run: async () => {
    throw notReady()
  },
}
