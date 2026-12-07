import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import vm from "node:vm"
import { describe, expect, it } from "vitest"

/**
 * The deployed functions bundle folds `process.env.NODE_ENV === "production"` to true.
 * The vault must still refuse memory and filesystem bytes when the host omits NODE_ENV,
 * and must still allow them when both emulator markers are present.
 * This runs the built artifact. A source-level assertion would miss the fold.
 */

const LIB = path.join(__dirname, "../lib")
const PROBE = path.join(LIB, "document-object-store.cjs")
const INDEX = path.join(LIB, "index.js")
const FORBIDDEN = "fs and memory backends are forbidden"

function sliceFunction(source: string, name: string): string {
  const marker = `function ${name}(`
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`bundle is missing function ${name}`)
  let depth = 0
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth += 1
    else if (source[i] === "}") {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`bundle function ${name} is unclosed`)
}

function deployedProduction(env: Record<string, string | undefined>): boolean {
  const bundle = readFileSync(INDEX, "utf8")
  const helpers = ["runtimeEnv", "envValue"]
    .map((name) => (bundle.includes(`function ${name}(`) ? sliceFunction(bundle, name) : ""))
    .filter((body) => body.length > 0)
  const fn = sliceFunction(bundle, "documentObjectDeployedProduction")
  const script = `${helpers.join("\n")}\n${fn}\ndocumentObjectDeployedProduction()`
  return vm.runInNewContext(script, { process: { env } }) as boolean
}

function runProbe(env: Record<string, string | undefined>, backend: "memory" | "fs"): string[] {
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) forwarded[name] = value
  }
  const root = mkdtempSync(path.join(tmpdir(), "vault-bundle-"))
  writeFileSync(path.join(root, "backup.bin"), Buffer.from([1]))
  const script = `
    const store = require(${JSON.stringify(PROBE)})
    const storagePath = "fs://firmA/documents/doc_probe/v1"
    const backup = ${JSON.stringify(path.join(root, "backup.bin"))}
    const spine = { hashKey() { return "h" } }
    const ops = [
      () => store.getImmutableDocumentObject(spine, "firmA", storagePath, "h"),
      () => store.deleteDocumentObject(storagePath),
      () => store.restoreDocumentObjectFile(storagePath, backup),
    ]
    ;(async () => {
      const results = []
      for (const op of ops) {
        try {
          await op()
          results.push("allowed")
        } catch (err) {
          results.push(err && err.message ? err.message : String(err))
        }
      }
      process.stdout.write(JSON.stringify(results))
    })().catch((err) => {
      process.stderr.write(err && err.stack ? err.stack : String(err))
      process.exit(1)
    })
  `
  try {
    const result = spawnSync(process.execPath, ["-e", script], {
      env: { ...forwarded, SIKANDER_DOCUMENT_OBJECT_BACKEND: backend, SIKANDER_DOCUMENT_OBJECT_ROOT: root },
      encoding: "utf8",
    })
    if (result.status !== 0) {
      throw new Error(`probe exited ${result.status}: ${result.stderr || result.stdout}`)
    }
    return JSON.parse(result.stdout) as string[]
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("functions document-object bundle", () => {
  it("refuses memory and fs in a production build even when runtime NODE_ENV is development", () => {
    expect(deployedProduction({})).toBe(true)
    expect(deployedProduction({ NODE_ENV: "development" })).toBe(true)
    expect(deployedProduction({ K_SERVICE: "api" })).toBe(true)
    expect(deployedProduction({ FUNCTION_TARGET: "api" })).toBe(true)
    expect(deployedProduction({ FUNCTIONS_EMULATOR: "true" })).toBe(true)
    expect(deployedProduction({ NODE_ENV: "development", FUNCTIONS_EMULATOR: "true", FIREBASE_CONFIG: '{"projectId":"demo-sikander"}' })).toBe(true)

    const shapes: Record<string, string | undefined>[] = [
      {},
      { NODE_ENV: "development" },
      { K_SERVICE: "api" },
      { FUNCTION_TARGET: "api" },
      { FUNCTIONS_EMULATOR: "true" },
      { NODE_ENV: "development", FUNCTIONS_EMULATOR: "true", FIREBASE_CONFIG: '{"projectId":"demo-sikander"}' },
    ]
    for (const backend of ["memory", "fs"] as const) {
      for (const env of shapes) {
        const results = runProbe(env, backend)
        expect(results, `${backend} ${JSON.stringify(env)}`).toHaveLength(3)
        for (const message of results) expect(message, `${backend} ${JSON.stringify(env)}`).toContain(FORBIDDEN)
        const ingest = runIngest({ ...env, SIKANDER_DOCUMENT_OBJECT_BACKEND: backend })
        expect(ingest, `${backend} ingest ${JSON.stringify(env)}`).toEqual({ status: 503, code: "vault_misconfigured" })
      }
    }
  })
})

function runIngest(env: Record<string, string | undefined>): { status: number; code?: string } {
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) forwarded[name] = value
  }
  const key = "ab".repeat(32)
  const script = `
    const store = require(${JSON.stringify(PROBE)})
    try {
      store.assertDocumentObjectIngestAllowed()
      process.stdout.write(JSON.stringify({ status: 200 }))
    } catch (err) {
      if (err && err.name === "DocumentObjectConfigurationError") {
        process.stdout.write(JSON.stringify({ status: 503, code: "vault_misconfigured" }))
      } else {
        process.stderr.write(err && err.stack ? err.stack : String(err))
        process.exit(1)
      }
    }
  `
  const result = spawnSync(process.execPath, ["-e", script], {
    env: {
      ...forwarded,
      SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY: key,
      SIKANDER_DOCUMENT_OBJECT_ROOT: forwarded.SIKANDER_DOCUMENT_OBJECT_ROOT ?? "/tmp/vault-prod-build",
    },
    encoding: "utf8",
  })
  if (result.status !== 0) throw new Error(`ingest probe exited ${result.status}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout) as { status: number; code?: string }
}
