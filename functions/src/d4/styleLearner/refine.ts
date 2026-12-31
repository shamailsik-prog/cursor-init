/**
 * Internal profile refinement from structured feedback (spec `refineProfile`).
 * Adjusts only aggregate open/close shapes — never stores draft bodies or client facts.
 */
import type { StyleFeatureBundle } from "./types"

export type StyleFeedbackDelta = {
  preferOpening?: string | null
  preferClosing?: string | null
  rating?: number | null
}

export function refineProfileFeatures(features: StyleFeatureBundle, delta: StyleFeedbackDelta): StyleFeatureBundle {
  const openings = [...features.openClose.openings]
  const closings = [...features.openClose.closings]
  if (typeof delta.preferOpening === "string" && delta.preferOpening.trim() !== "") {
    const shape = delta.preferOpening.trim()
    if (!openings.includes(shape)) openings.unshift(shape)
  }
  if (typeof delta.preferClosing === "string" && delta.preferClosing.trim() !== "") {
    const shape = delta.preferClosing.trim()
    if (!closings.includes(shape)) closings.unshift(shape)
  }
  return {
    ...features,
    openClose: {
      openings: openings.slice(0, 12),
      closings: closings.slice(0, 12),
    },
  }
}