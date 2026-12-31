/**
 * Read path for downstream drafting (Ghost Writer) without coupling this module to ops handlers.
 * Returns null when absent or above the caller's clearance (fail closed).
 */
import type { Classification } from "@/platform/p1/types"
import { adminDb } from "../../admin"
import { isKnownClassification } from "../../p5/classification"
import { withinClearance } from "./access"
import { styleProfileDocId } from "./ids"
import type { StyleFeatureBundle, StyleProfileScope } from "./types"

export type ConsumerStyleProfile = {
  profileId: string
  firmId: string
  scope: StyleProfileScope
  partnerUserId: string | null
  classification: Classification
  status: "draft" | "approved"
  version: number
  features: StyleFeatureBundle
}

export async function loadStyleProfileForConsumer(
  firmId: string,
  clearance: Classification,
  scope: StyleProfileScope,
  partnerUserId: string | null
): Promise<ConsumerStyleProfile | null> {
  const profileId = styleProfileDocId(firmId, scope, partnerUserId)
  const snap = await adminDb().collection("firm_style_profiles").doc(profileId).get()
  const row = snap.data()
  if (!row || row.firmId !== firmId) return null
  if (!isKnownClassification(row.classification)) return null
  if (!withinClearance(row.classification, clearance)) return null
  if (row.status !== "approved" && row.status !== "draft") return null
  const features = row.features as StyleFeatureBundle | undefined
  if (!features || typeof features !== "object") return null
  return {
    profileId,
    firmId,
    scope: row.scope === "partner" ? "partner" : "firm",
    partnerUserId: typeof row.partnerUserId === "string" ? row.partnerUserId : null,
    classification: row.classification,
    status: row.status === "approved" ? "approved" : "draft",
    version: typeof row.version === "number" ? row.version : 1,
    features,
  }
}