/**
 * Internal profile refinement from structured feedback (spec `refineProfile`).
 * Adjusts only aggregate open/close slot enums — never stores draft bodies or client facts.
 */
import type { ClosingSlot, OpeningSlot } from "./vocabulary"
import type { StyleFeatureBundle } from "./types"

export type StyleFeedbackDelta = {
  preferOpeningSlot?: OpeningSlot | null
  preferClosingSlot?: ClosingSlot | null
  rating?: number | null
}

export function refineProfileFeatures(features: StyleFeatureBundle, delta: StyleFeedbackDelta): StyleFeatureBundle {
  const openingSlots = [...features.openClose.openingSlots]
  const closingSlots = [...features.openClose.closingSlots]
  if (delta.preferOpeningSlot && !openingSlots.includes(delta.preferOpeningSlot)) {
    openingSlots.unshift(delta.preferOpeningSlot)
  }
  if (delta.preferClosingSlot && !closingSlots.includes(delta.preferClosingSlot)) {
    closingSlots.unshift(delta.preferClosingSlot)
  }
  return {
    ...features,
    openClose: {
      openingSlots: openingSlots.slice(0, 12),
      closingSlots: closingSlots.slice(0, 12),
    },
  }
}