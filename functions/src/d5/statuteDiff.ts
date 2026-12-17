/**
 * Token-level diff of two corpus statute versions. Both strings must already be corpus text: this
 * module does not fetch or invent a version. Empty input is a valid corpus value (repealed / blank).
 *
 * Sections are short. The LCS table is capped so a runaway input cannot allocate tens of megabytes
 * in the Functions process; over the cap the texts are compared as whole strings.
 */

export type StatuteDiffOp = { type: "eq" | "add" | "del"; text: string }

const TOKEN = /[A-Za-z0-9]+|[^\sA-Za-z0-9]+|\s+/g
/** Tokens per side. A typical section is far below this. */
export const DIFF_TOKEN_CAP = 1500

export function tokenizeStatuteText(text: string): string[] {
  return text.match(TOKEN) ?? (text === "" ? [] : [text])
}

function collapse(raw: readonly StatuteDiffOp[]): StatuteDiffOp[] {
  const collapsed: StatuteDiffOp[] = []
  for (const op of raw) {
    if (op.text === "") continue
    const last = collapsed[collapsed.length - 1]
    if (last && last.type === op.type) last.text += op.text
    else collapsed.push({ type: op.type, text: op.text })
  }
  return collapsed
}

function whole(before: string, after: string): StatuteDiffOp[] {
  if (before === after) return before === "" ? [] : [{ type: "eq", text: before }]
  const ops: StatuteDiffOp[] = []
  if (before) ops.push({ type: "del", text: before })
  if (after) ops.push({ type: "add", text: after })
  return ops
}

/**
 * Longest common subsequence on tokens, then collapsed runs. `before` is the earlier version,
 * `after` the later one.
 */
export function diffStatuteText(before: string, after: string): StatuteDiffOp[] {
  if (before === after) return before === "" ? [] : [{ type: "eq", text: before }]
  const a = tokenizeStatuteText(before)
  const b = tokenizeStatuteText(after)
  if (a.length > DIFF_TOKEN_CAP || b.length > DIFF_TOKEN_CAP) return whole(before, after)

  const n = a.length
  const m = b.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!
    const next = dp[i + 1]!
    for (let j = m - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!)
    }
  }

  const raw: StatuteDiffOp[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ type: "eq", text: a[i]! })
      i += 1
      j += 1
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      raw.push({ type: "del", text: a[i]! })
      i += 1
    } else {
      raw.push({ type: "add", text: b[j]! })
      j += 1
    }
  }
  while (i < n) {
    raw.push({ type: "del", text: a[i]! })
    i += 1
  }
  while (j < m) {
    raw.push({ type: "add", text: b[j]! })
    j += 1
  }
  return collapse(raw)
}
