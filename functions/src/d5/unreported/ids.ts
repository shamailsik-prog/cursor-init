import { createHash } from "node:crypto"

export function unreportedJudgmentId(firmId: string, nonce: string): string {
  return `urj_${createHash("sha256").update(`${firmId}\n${nonce}`).digest("hex").slice(0, 32)}`
}
