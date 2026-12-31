import { createHash } from "node:crypto"

/** Stable matter artefact id: one living compendium per firm + matter + note. */
export function compendiumId(firmId: string, matterId: string, noteId: string): string {
  const digest = createHash("sha256").update(`${firmId}\n${matterId}\n${noteId}`).digest("hex").slice(0, 32)
  return `cmp_${digest}`
}

export function compendiumVersionId(compendiumIdValue: string, version: number): string {
  return `${compendiumIdValue}_${version}`
}
