function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body)
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null
}

/** Corpus statute id from getStatute / a search hit. */
export function statuteIdOf(body: unknown): string | null {
  if (!isRecord(body)) return null
  if (isRecord(body.statute)) return nonEmpty(body.statute.id)
  return nonEmpty(body.id)
}

export function sectionIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.sectionId) : null
}

export function pinIdOf(body: unknown): string | null {
  return isRecord(body) ? nonEmpty(body.pinId) : null
}

/** List reads use the same "list" marker as the practice home, only when items is an array. */
export function searchListMarker(body: unknown): string | null {
  return isRecord(body) && Array.isArray(body.items) ? "list" : null
}
