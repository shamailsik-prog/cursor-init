export type SearchHitTarget = { kind: "section"; id: string } | { kind: "act"; id: string }

/**
 * Section hits open the provision. Act hits (empty sectionId) open the tree. A missing id is not
 * invented.
 */
export function searchHitTarget(
  item: Record<string, unknown>,
  statute: { id?: string }
): SearchHitTarget | null {
  const sectionId = typeof item.sectionId === "string" ? item.sectionId.trim() : ""
  if (sectionId) return { kind: "section", id: sectionId }
  if (typeof statute.id === "string" && statute.id !== "") return { kind: "act", id: statute.id }
  return null
}
