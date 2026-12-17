/**
 * Derived statute tree (Layer 19 L19.7) from Annex A rows. There is no `statute_node` table in the
 * applied DDL, and this module does not add one. Act / Part / Chapter come from `statute` and
 * `statute_section.chapter`; Section / sub-section / clause come from `section_number`.
 *
 * Node ids are `node:…` so they cannot be mistaken for corpus UUIDs. Section text is never stored
 * here: opening a provision uses `sectionId` from the corpus row.
 */

export const STATUTE_NODE_KINDS = ["act", "part", "chapter", "section", "subsection", "clause", "schedule"] as const
export type StatuteNodeKind = (typeof STATUTE_NODE_KINDS)[number]

export type StatuteNode = {
  id: string
  statuteId: string
  parentId: string | null
  kind: StatuteNodeKind
  label: string
  title: string
  ordinal: number
  path: string
  /** Corpus `statute_section.id` when this node is a real provision. Absent on grouping nodes. */
  sectionId?: string
}

export type StatuteTreeInput = {
  id: string
  name: string
  shortName: string | null
  yearEnacted: number | null
}

export type StatuteSectionInput = {
  id: string
  statuteId: string
  sectionNumber: string
  chapter: string | null
  currentTitle: string | null
}

export type ParsedChapter = { part: string | null; chapter: string | null; schedule: string | null }

export type ParsedSectionNumber = {
  section: string
  subsection: string | null
  clause: string | null
}

const NODE = (parts: string[]) => `node:${parts.map(encodeURIComponent).join("/")}`

/** Split `chapter` into Part / Chapter / Schedule using the Act's own labels, not invented names. */
export function parseChapter(raw: string | null | undefined): ParsedChapter {
  if (typeof raw !== "string") return { part: null, chapter: null, schedule: null }
  const text = raw.trim()
  if (text === "") return { part: null, chapter: null, schedule: null }
  const schedule = text.match(/\bSchedule\s+([A-Z0-9IVXLC]+)\b/i)
  const part = text.match(/\bPart\s+([A-Z0-9IVXLC]+)\b/i)
  const chapter = text.match(/\bChapter\s+([A-Z0-9IVXLC]+)\b/i)
  if (schedule || part || chapter) {
    return {
      part: part ? `Part ${part[1]!.toUpperCase()}` : null,
      chapter: chapter ? `Chapter ${chapter[1]!.toUpperCase()}` : null,
      schedule: schedule ? `Schedule ${schedule[1]!.toUpperCase()}` : null,
    }
  }
  return { part: null, chapter: text, schedule: null }
}

/**
 * `12(2)(a)` → section 12, subsection 2, clause a. `489-F` stays one section: the hyphen is the
 * Act's own number, not a sub-section.
 */
export function parseSectionNumber(raw: string): ParsedSectionNumber {
  const text = raw.trim()
  const nested = /^([^()]+?)\((\d+[A-Za-z]*)\)(?:\(([A-Za-z])\))?$/.exec(text)
  if (nested) {
    return {
      section: nested[1]!.trim(),
      subsection: nested[2]!,
      clause: nested[3] ?? null,
    }
  }
  return { section: text, subsection: null, clause: null }
}

/** Merge key for a heading: case and interior whitespace do not distinguish groups. */
export function headingKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase()
}

function compareLabels(a: string, b: string): number {
  const chunks = (s: string) => s.split(/(\d+)/).filter((p) => p !== "")
  const left = chunks(a)
  const right = chunks(b)
  const n = Math.max(left.length, right.length)
  for (let i = 0; i < n; i++) {
    const x = left[i] ?? ""
    const y = right[i] ?? ""
    const xn = /^\d+$/.test(x) ? Number(x) : NaN
    const yn = /^\d+$/.test(y) ? Number(y) : NaN
    if (!Number.isNaN(xn) && !Number.isNaN(yn) && xn !== yn) return xn - yn
    const c = x.localeCompare(y, "en", { numeric: true, sensitivity: "base" })
    if (c !== 0) return c
  }
  return 0
}

function upsert(
  byId: Map<string, StatuteNode>,
  order: string[],
  node: Omit<StatuteNode, "ordinal">
): StatuteNode {
  const existing = byId.get(node.id)
  if (existing) {
    if (node.sectionId && !existing.sectionId) existing.sectionId = node.sectionId
    if (node.title && !existing.title) existing.title = node.title
    return existing
  }
  const created: StatuteNode = { ...node, ordinal: order.length }
  byId.set(created.id, created)
  order.push(created.id)
  return created
}

/** One Act's tree. Sections of another statute are ignored. */
export function buildStatuteTree(statute: StatuteTreeInput, sections: readonly StatuteSectionInput[]): StatuteNode[] {
  const byId = new Map<string, StatuteNode>()
  const order: string[] = []
  const actId = NODE([statute.id])
  upsert(byId, order, {
    id: actId,
    statuteId: statute.id,
    parentId: null,
    kind: "act",
    label: statute.shortName || statute.name,
    title: statute.yearEnacted ? `${statute.name} (${statute.yearEnacted})` : statute.name,
    path: `/${statute.id}`,
  })

  const owned = sections.filter((s) => s.statuteId === statute.id)
  owned.sort((a, b) => {
    const ca = parseChapter(a.chapter)
    const cb = parseChapter(b.chapter)
    const part = compareLabels(ca.part ?? "", cb.part ?? "")
    if (part !== 0) return part
    const chapter = compareLabels(
      headingKey(ca.chapter ?? ca.schedule ?? ""),
      headingKey(cb.chapter ?? cb.schedule ?? "")
    )
    if (chapter !== 0) return chapter
    return compareLabels(a.sectionNumber, b.sectionNumber)
  })

  for (const row of owned) {
    const parsedChapter = parseChapter(row.chapter)
    let parentId = actId
    let path = `/${statute.id}`

    if (parsedChapter.part) {
      path += `/${parsedChapter.part}`
      const partId = NODE([statute.id, "part", parsedChapter.part])
      upsert(byId, order, {
        id: partId,
        statuteId: statute.id,
        parentId,
        kind: "part",
        label: parsedChapter.part,
        title: parsedChapter.part,
        path,
      })
      parentId = partId
    }

    // Free-text headings (e.g. "Order XX") stay grouping keys. [REQUIRES VERIFICATION] that a
    // live CPC corpus stores Orders on statute_section.chapter this way.
    const chapterLabel = parsedChapter.chapter
    const chapterKey = chapterLabel ? headingKey(chapterLabel) : ""
    const group = parsedChapter.schedule
      ? { kind: "schedule" as const, label: parsedChapter.schedule, key: headingKey(parsedChapter.schedule) }
      : chapterLabel
        ? { kind: "chapter" as const, label: chapterLabel, key: chapterKey }
        : null
    if (group) {
      path += `/${group.label}`
      const groupId = NODE([statute.id, parsedChapter.part ?? "", group.kind, group.key])
      upsert(byId, order, {
        id: groupId,
        statuteId: statute.id,
        parentId,
        kind: group.kind,
        label: group.label,
        title: group.label,
        path,
      })
      parentId = groupId
    }

    const parsed = parseSectionNumber(row.sectionNumber)
    path += `/${parsed.section}`
    const ancestors = [
      statute.id,
      parsedChapter.part ?? "",
      chapterKey,
      parsedChapter.schedule ?? "",
      "section",
      parsed.section,
    ]
    const sectionNodeId = NODE(ancestors)
    const sectionIsLeaf = parsed.subsection === null
    upsert(byId, order, {
      id: sectionNodeId,
      statuteId: statute.id,
      parentId,
      kind: "section",
      label: parsed.section,
      title: sectionIsLeaf ? (row.currentTitle ?? parsed.section) : parsed.section,
      path,
      sectionId: sectionIsLeaf ? row.id : undefined,
    })
    parentId = sectionNodeId

    if (parsed.subsection) {
      path += `/(${parsed.subsection})`
      const subId = NODE([...ancestors, parsed.subsection])
      const subIsLeaf = parsed.clause === null
      upsert(byId, order, {
        id: subId,
        statuteId: statute.id,
        parentId,
        kind: "subsection",
        label: `(${parsed.subsection})`,
        title: subIsLeaf ? (row.currentTitle ?? `${parsed.section}(${parsed.subsection})`) : `(${parsed.subsection})`,
        path,
        sectionId: subIsLeaf ? row.id : undefined,
      })
      parentId = subId
    }

    if (parsed.clause) {
      path += `/(${parsed.clause})`
      const clauseId = NODE([...ancestors, parsed.subsection ?? "", parsed.clause])
      upsert(byId, order, {
        id: clauseId,
        statuteId: statute.id,
        parentId,
        kind: "clause",
        label: `(${parsed.clause})`,
        title: row.currentTitle ?? `${row.sectionNumber}`,
        path,
        sectionId: row.id,
      })
    }
  }

  const nodes = order.map((id, i) => {
    const node = byId.get(id)!
    return { ...node, ordinal: i }
  })
  return nodes
}
