import { createHash } from "node:crypto"

export function draftCritiqueId(firmId: string, nonce: string): string {
  return createHash("sha256").update(`draft-critique:${firmId}:${nonce}`, "utf8").digest("hex").slice(0, 32)
}
