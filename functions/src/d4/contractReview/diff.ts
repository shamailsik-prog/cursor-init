/**
 * Line-based unified diff. Used for redlines and version comparison.
 * No third-party library.
 */

import type { UnifiedHunk } from "./types"

const CONTEXT = 2

function lcs(a: string[], b: string[]): number[][] {
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1]! + 1) : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  return dp
}

type Edit = { kind: "eq" | "add" | "del"; text: string }

function edits(a: string[], b: string[]): Edit[] {
  const dp = lcs(a, b)
  const out: Edit[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "eq", text: a[i]! })
      i += 1
      j += 1
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i]! })
      i += 1
    } else {
      out.push({ kind: "add", text: b[j]! })
      j += 1
    }
  }
  while (i < a.length) {
    out.push({ kind: "del", text: a[i]! })
    i += 1
  }
  while (j < b.length) {
    out.push({ kind: "add", text: b[j]! })
    j += 1
  }
  return out
}

export function unifiedDiff(before: string, after: string): UnifiedHunk[] {
  const a = before.replace(/\r\n/g, "\n").split("\n")
  const b = after.replace(/\r\n/g, "\n").split("\n")
  const stream = edits(a, b)
  if (stream.every((row) => row.kind === "eq")) return []

  const hunks: UnifiedHunk[] = []
  let cursor = 0
  while (cursor < stream.length) {
    while (cursor < stream.length && stream[cursor]!.kind === "eq") cursor += 1
    if (cursor >= stream.length) break
    const start = Math.max(0, cursor - CONTEXT)
    let end = cursor
    while (end < stream.length) {
      if (stream[end]!.kind !== "eq") {
        end += 1
        continue
      }
      let run = 0
      while (end + run < stream.length && stream[end + run]!.kind === "eq") run += 1
      if (run > CONTEXT * 2 && end > cursor) break
      end += run
    }
    const slice = stream.slice(start, Math.min(stream.length, end + CONTEXT))
    const left = slice.filter((row) => row.kind !== "add").length
    const right = slice.filter((row) => row.kind !== "del").length
    hunks.push({
      header: `@@ -${start + 1},${left} +${start + 1},${right} @@`,
      lines: slice,
    })
    cursor = Math.min(stream.length, end + CONTEXT)
  }
  return hunks
}

export function renderDiff(hunks: readonly UnifiedHunk[]): string {
  if (hunks.length === 0) return "(no textual difference)"
  const lines: string[] = []
  for (const hunk of hunks) {
    lines.push(hunk.header)
    for (const row of hunk.lines) {
      const mark = row.kind === "eq" ? " " : row.kind === "add" ? "+" : "-"
      lines.push(`${mark}${row.text}`)
    }
  }
  return lines.join("\n")
}
