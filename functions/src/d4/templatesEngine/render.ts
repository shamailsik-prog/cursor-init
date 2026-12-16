/**
 * Module 30 — Templates Engine renderer.
 *
 * Variables: `{{name}}`. Conditionals: `{{#if name}}...{{/if}}` and
 * `{{#unless name}}...{{/unless}}`. Nested conditionals are allowed. A
 * malformed template is refused rather than half-rendered.
 *
 * Facts always come from the caller-supplied map (the matter). Template text
 * is style only. Unknown or missing required variables fail closed.
 */

export type TemplateVariable = { name: string; required: boolean; description: string }

export type RenderFailure = { code: "missing_variable" | "unknown_variable" | "malformed_template"; detail: string }

export type RenderResult = { ok: true; text: string } | { ok: false; error: RenderFailure }

const VAR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

export function isTemplateVariableName(value: string): boolean {
  return VAR_NAME.test(value)
}

function truthy(value: string | undefined): boolean {
  if (value === undefined) return false
  const trimmed = value.trim()
  if (trimmed === "" || trimmed === "0" || trimmed.toLowerCase() === "false" || trimmed.toLowerCase() === "no") {
    return false
  }
  return true
}

/**
 * Renders `source` against `values`. Required names in `schema` must be present
 * and non-blank. Extra values are ignored. A `{{name}}` that is not in `schema`
 * is `unknown_variable`.
 */
export function renderTemplate(
  source: string,
  schema: readonly TemplateVariable[],
  values: Record<string, string>
): RenderResult {
  const byName = new Map(schema.map((v) => [v.name, v]))
  for (const v of schema) {
    if (!VAR_NAME.test(v.name)) return { ok: false, error: { code: "malformed_template", detail: v.name } }
    if (v.required && (values[v.name] === undefined || values[v.name]!.trim() === "")) {
      return { ok: false, error: { code: "missing_variable", detail: v.name } }
    }
  }

  type Frame = { kind: "if" | "unless"; keep: boolean }
  const stack: Frame[] = []
  let out = ""
  let i = 0
  while (i < source.length) {
    const start = source.indexOf("{{", i)
    if (start < 0) {
      if (stack.every((f) => f.keep)) out += source.slice(i)
      break
    }
    if (stack.every((f) => f.keep)) out += source.slice(i, start)
    const end = source.indexOf("}}", start + 2)
    if (end < 0) return { ok: false, error: { code: "malformed_template", detail: "unclosed" } }
    const inner = source.slice(start + 2, end).trim()
    i = end + 2

    if (inner.startsWith("#if ")) {
      const name = inner.slice(4).trim()
      if (!VAR_NAME.test(name)) return { ok: false, error: { code: "malformed_template", detail: inner } }
      if (!byName.has(name)) return { ok: false, error: { code: "unknown_variable", detail: name } }
      const parent = stack.every((f) => f.keep)
      stack.push({ kind: "if", keep: parent && truthy(values[name]) })
      continue
    }
    if (inner.startsWith("#unless ")) {
      const name = inner.slice(8).trim()
      if (!VAR_NAME.test(name)) return { ok: false, error: { code: "malformed_template", detail: inner } }
      if (!byName.has(name)) return { ok: false, error: { code: "unknown_variable", detail: name } }
      const parent = stack.every((f) => f.keep)
      stack.push({ kind: "unless", keep: parent && !truthy(values[name]) })
      continue
    }
    if (inner === "/if") {
      const frame = stack.pop()
      if (!frame || frame.kind !== "if") return { ok: false, error: { code: "malformed_template", detail: "/if" } }
      continue
    }
    if (inner === "/unless") {
      const frame = stack.pop()
      if (!frame || frame.kind !== "unless") return { ok: false, error: { code: "malformed_template", detail: "/unless" } }
      continue
    }
    if (!VAR_NAME.test(inner)) return { ok: false, error: { code: "malformed_template", detail: inner } }
    if (!byName.has(inner)) return { ok: false, error: { code: "unknown_variable", detail: inner } }
    if (stack.every((f) => f.keep)) out += values[inner] ?? ""
  }
  if (stack.length > 0) return { ok: false, error: { code: "malformed_template", detail: "unclosed_conditional" } }
  return { ok: true, text: out }
}

/**
 * Save-time check: the body must render against only the declared schema.
 * Placeholder values satisfy required names so an undeclared `{{partyBB}}` is
 * `unknown_variable` rather than a missing matter fact.
 */
export function validateTemplateAgainstSchema(source: string, schema: readonly TemplateVariable[]): RenderResult {
  const values: Record<string, string> = {}
  for (const v of schema) values[v.name] = "placeholder"
  return renderTemplate(source, schema, values)
}

/** Named fields of a variables object on a POST body. Unknown keys are ignored; non-strings are refused. */
export function parseVariableMap(raw: unknown): Record<string, string> | { error: "invalid_variables" } {
  if (raw === undefined) return {}
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { error: "invalid_variables" }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!VAR_NAME.test(key) || typeof value !== "string") return { error: "invalid_variables" }
    if (value.length > 8000) return { error: "invalid_variables" }
    out[key] = value
  }
  return out
}
