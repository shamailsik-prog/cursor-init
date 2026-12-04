/**
 * FIREBASE_SERVICE_ACCOUNT_JSON — server-only Firebase Admin credential for hosts
 * with no key file (Vercel). The private key is generated in the test process.
 * Nothing in this file is a credential.
 */
import { generateKeyPairSync } from "node:crypto"
import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { cert } from "firebase-admin/app"
import {
  FirebaseServiceAccountParseError,
  selectFirebaseAdminCredential,
} from "@/platform/firebase/adminCredential"

const ROOT = path.resolve(__dirname, "..")
const MARKER = "leak-marker-7c2e"

function rsaPem(): string {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  })
  if (typeof privateKey !== "string") throw new Error("expected a pem string")
  return privateKey
}

/** One throwaway key for rejection cases, so a private-key failure is not what the assertion sees. */
const TEST_PEM = rsaPem()

function rejectedAccount(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    type: "service_account",
    project_id: "p",
    client_email: "a@b.c",
    private_key: TEST_PEM,
    ...overrides,
  })
}

function accountJson(pem: string, privateKeyField: string = pem): string {
  return JSON.stringify({
    type: "service_account",
    project_id: "proj-json",
    client_email: "runtime@proj-json.iam.gserviceaccount.com",
    private_key: privateKeyField,
  })
}

function env(vars: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return vars as NodeJS.ProcessEnv
}

function dumped(err: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  const walk = (value: unknown, depth: number) => {
    if (value === null || value === undefined || depth > 5) return
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value))
      return
    }
    if (typeof value !== "object") return
    if (seen.has(value)) return
    seen.add(value)
    for (const key of Object.getOwnPropertyNames(value)) {
      parts.push(key)
      walk((value as Record<string, unknown>)[key], depth + 1)
    }
  }
  walk(err, 0)
  return parts.join("\n")
}

function spyConsole(): { text: () => string; restore: () => void } {
  const lines: string[] = []
  const methods = ["log", "info", "warn", "error", "debug"] as const
  const spies = methods.map((name) =>
    vi.spyOn(console, name).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    })
  )
  return {
    text: () => lines.join("\n"),
    restore: () => {
      for (const spy of spies) spy.mockRestore()
    },
  }
}

function assertNoLeak(blobs: string[], needles: string[]) {
  for (const blob of blobs) {
    for (const needle of needles) {
      expect(blob.includes(needle)).toBe(false)
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("selectFirebaseAdminCredential", () => {
  it("parses a service-account JSON object and normalises escaped newlines in private_key", () => {
    const pem = rsaPem()
    const escaped = pem.replace(/\n/g, "\\n")
    const raw = accountJson(pem, escaped)
    const logs = spyConsole()
    const plan = selectFirebaseAdminCredential(env({ FIREBASE_SERVICE_ACCOUNT_JSON: `  ${raw}  ` }))
    logs.restore()
    expect(plan).toEqual({
      source: "service-account-json",
      cert: {
        projectId: "proj-json",
        clientEmail: "runtime@proj-json.iam.gserviceaccount.com",
        privateKey: pem,
      },
    })
    if (plan.source === "service-account-json") {
      expect(cert(plan.cert).getAccessToken).toEqual(expect.any(Function))
    }
    assertNoLeak([logs.text()], [raw, pem, escaped])
  })

  it("accepts camelCase service-account fields", () => {
    const pem = rsaPem()
    const raw = JSON.stringify({
      type: "service_account",
      projectId: "proj-camel",
      clientEmail: "runtime@proj-camel.iam.gserviceaccount.com",
      privateKey: pem,
    })
    expect(selectFirebaseAdminCredential(env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw }))).toEqual({
      source: "service-account-json",
      cert: {
        projectId: "proj-camel",
        clientEmail: "runtime@proj-camel.iam.gserviceaccount.com",
        privateKey: pem,
      },
    })
  })

  it("accepts base64 of the same JSON when the value does not start with '{'", () => {
    const pem = rsaPem()
    const rawJson = accountJson(pem)
    const b64 = Buffer.from(rawJson, "utf8").toString("base64")
    expect(b64.startsWith("{")).toBe(false)
    const wrapped = b64.replace(/(.{64})/g, "$1\n")
    const plan = selectFirebaseAdminCredential(env({ FIREBASE_SERVICE_ACCOUNT_JSON: wrapped }))
    expect(plan).toMatchObject({
      source: "service-account-json",
      cert: { projectId: "proj-json", clientEmail: "runtime@proj-json.iam.gserviceaccount.com", privateKey: pem },
    })
  })

  it("prefers the JSON over a key-file path, then the path, then application default", () => {
    const pem = rsaPem()
    const raw = accountJson(pem)
    expect(
      selectFirebaseAdminCredential(
        env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw, GOOGLE_APPLICATION_CREDENTIALS: "/no/such/key.json" })
      ).source
    ).toBe("service-account-json")
    for (const blank of ["", "   ", "\n\t"]) {
      let thrown: unknown
      try {
        selectFirebaseAdminCredential(
          env({ FIREBASE_SERVICE_ACCOUNT_JSON: blank, GOOGLE_APPLICATION_CREDENTIALS: " /k.json " })
        )
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
      expect((thrown as Error).message).toBe("firebase service account credential is not configured")
      expect((thrown as Error).message.includes("FIREBASE_")).toBe(false)
    }
    expect(
      selectFirebaseAdminCredential(env({ GOOGLE_APPLICATION_CREDENTIALS: "/k.json" }))
    ).toEqual({ source: "google-application-credentials" })
    expect(selectFirebaseAdminCredential(env({ GOOGLE_APPLICATION_CREDENTIALS: "   " }))).toEqual({
      source: "application-default",
    })
    expect(selectFirebaseAdminCredential(env({}))).toEqual({ source: "application-default" })
  })

  it("fails closed on a malformed value and does not fall through or leak it", () => {
    const logs = spyConsole()
    const raw = `{"private_key":"${MARKER}","project_id":"p","client_email":"a@b.c"}`
    let thrown: unknown
    try {
      selectFirebaseAdminCredential(
        env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw, GOOGLE_APPLICATION_CREDENTIALS: "/k.json" })
      )
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
    expect((thrown as Error).message).toBe("firebase service account credential is not configured")
    expect((thrown as Error & { cause?: unknown }).cause).toBeUndefined()
    assertNoLeak([dumped(thrown), logs.text()], [MARKER, raw])
    logs.restore()
  })

  it.each([
    ["not json", MARKER],
    ["empty object", "{}"],
    ["array", "[1]"],
    ["null", "null"],
    ["missing key", JSON.stringify({ project_id: "p", client_email: "a@b.c" })],
    ["non-string project", rejectedAccount({ project_id: 1 })],
    ["base64 of garbage", Buffer.from(MARKER, "utf8").toString("base64")],
    ["wrong type", rejectedAccount({ type: "authorized_user" })],
    ["blank project id", rejectedAccount({ project_id: "  " })],
    ["blank client email", rejectedAccount({ client_email: "" })],
    ["blank private key", JSON.stringify({ type: "service_account", project_id: "p", client_email: "a@b.c", private_key: "  " })],
  ])("rejects %s without echoing the value", (_label, raw) => {
    const logs = spyConsole()
    let thrown: unknown
    try {
      selectFirebaseAdminCredential(env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw }))
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
    assertNoLeak([dumped(thrown), (thrown as Error).message, logs.text()], [raw, MARKER])
    logs.restore()
  })
})

describe("project id field names and FIREBASE_PROJECT_ID", () => {
  it("accepts project_id and projectId when they name the same project", () => {
    const pem = rsaPem()
    const raw = JSON.stringify({
      type: "service_account",
      project_id: "proj-json",
      projectId: "proj-json",
      client_email: "runtime@proj-json.iam.gserviceaccount.com",
      privateKey: pem,
    })
    const plan = selectFirebaseAdminCredential(
      env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw, FIREBASE_PROJECT_ID: "proj-json" })
    )
    expect(plan).toMatchObject({ source: "service-account-json", cert: { projectId: "proj-json" } })
  })

  it("rejects project_id and projectId when they differ, without echoing either", () => {
    const pem = rsaPem()
    const raw = JSON.stringify({
      type: "service_account",
      project_id: "proj-snake",
      projectId: "proj-camel",
      client_email: "runtime@proj-json.iam.gserviceaccount.com",
      private_key: pem,
    })
    let thrown: unknown
    try {
      selectFirebaseAdminCredential(env({ FIREBASE_SERVICE_ACCOUNT_JSON: raw }))
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
    assertNoLeak([dumped(thrown), (thrown as Error).message], [raw, pem, "proj-snake", "proj-camel", "FIREBASE_"])
  })

  it.each(["FIREBASE_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"])(
    "rejects a differing %s and does not fall through",
    (name) => {
      const pem = rsaPem()
      const raw = accountJson(pem)
      let thrown: unknown
      try {
        selectFirebaseAdminCredential(
          env({
            FIREBASE_SERVICE_ACCOUNT_JSON: raw,
            [name]: "env-project",
            GOOGLE_APPLICATION_CREDENTIALS: "/k.json",
          })
        )
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
      expect((thrown as Error).message).toBe("firebase service account credential is not configured")
      assertNoLeak(
        [dumped(thrown), (thrown as Error).message],
        [raw, pem, name, "env-project", "FIREBASE_SERVICE_ACCOUNT_JSON"]
      )
    }
  )

  it.each(["FIREBASE_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"])(
    "treats a whitespace-only %s as unset",
    (name) => {
      const pem = rsaPem()
      const plan = selectFirebaseAdminCredential(
        env({ FIREBASE_SERVICE_ACCOUNT_JSON: accountJson(pem), [name]: " \n\t " })
      )
      expect(plan).toMatchObject({ source: "service-account-json", cert: { projectId: "proj-json", privateKey: pem } })
    }
  )

  it("accepts all three project-id variables when each equals the JSON project id", () => {
    const pem = rsaPem()
    const plan = selectFirebaseAdminCredential(
      env({
        FIREBASE_SERVICE_ACCOUNT_JSON: accountJson(pem),
        FIREBASE_PROJECT_ID: "proj-json",
        GOOGLE_CLOUD_PROJECT: "proj-json",
        GCLOUD_PROJECT: "proj-json",
      })
    )
    expect(plan).toMatchObject({ source: "service-account-json", cert: { projectId: "proj-json" } })
  })

  it("rejects when one project-id variable matches and another differs", () => {
    const pem = rsaPem()
    expect(() =>
      selectFirebaseAdminCredential(
        env({
          FIREBASE_SERVICE_ACCOUNT_JSON: accountJson(pem),
          FIREBASE_PROJECT_ID: "proj-json",
          GOOGLE_CLOUD_PROJECT: "proj-json",
          GCLOUD_PROJECT: "other-project",
        })
      )
    ).toThrow(FirebaseServiceAccountParseError)
  })

  it.each([
    ["FIREBASE_PROJECT_ID", "proj", "proj-stg"],
    ["GOOGLE_CLOUD_PROJECT", "proj", "proj-stg"],
    ["GCLOUD_PROJECT", "proj", "proj-stg"],
    ["FIREBASE_PROJECT_ID", "proj-stg", "proj"],
    ["GOOGLE_CLOUD_PROJECT", "proj-stg", "proj"],
    ["GCLOUD_PROJECT", "proj-stg", "proj"],
    ["FIREBASE_PROJECT_ID", "Proj-Stg", "proj-stg"],
    ["GOOGLE_CLOUD_PROJECT", "Proj-Stg", "proj-stg"],
    ["GCLOUD_PROJECT", "Proj-Stg", "proj-stg"],
  ])(
    "rejects %s %s against JSON project %s when NODE_ENV is production",
    (name, envProject, jsonProject) => {
      const pem = rsaPem()
      const raw = JSON.stringify({
        type: "service_account",
        project_id: jsonProject,
        client_email: "runtime@proj-json.iam.gserviceaccount.com",
        private_key: pem,
      })
      let thrown: unknown
      try {
        selectFirebaseAdminCredential(
          env({
            NODE_ENV: "production",
            FIREBASE_SERVICE_ACCOUNT_JSON: raw,
            [name]: envProject,
            GOOGLE_APPLICATION_CREDENTIALS: "/k.json",
          })
        )
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(FirebaseServiceAccountParseError)
      expect((thrown as Error).message).toBe("firebase service account credential is not configured")
      assertNoLeak([dumped(thrown), (thrown as Error).message], [raw, pem, envProject, jsonProject, name])
    }
  )

  it("accepts an equal project id when NODE_ENV is production", () => {
    const pem = rsaPem()
    const plan = selectFirebaseAdminCredential(
      env({
        NODE_ENV: "production",
        FIREBASE_SERVICE_ACCOUNT_JSON: accountJson(pem),
        FIREBASE_PROJECT_ID: "proj-json",
        GOOGLE_CLOUD_PROJECT: "proj-json",
        GCLOUD_PROJECT: "proj-json",
      })
    )
    expect(plan).toMatchObject({ source: "service-account-json", cert: { projectId: "proj-json" } })
  })
})

describe("FIREBASE_SERVICE_ACCOUNT_JSON stays off the client", () => {
  it("is not a NEXT_PUBLIC_ variable and is not imported by a client component", () => {
    const modulePath = path.join(ROOT, "platform/firebase/adminCredential.ts")
    const source = readFileSync(modulePath, "utf8")
    expect(source).not.toContain("NEXT_PUBLIC_")
    expect(source).toContain('import "server-only"')

    const clientFiles = sourceFiles().filter((rel) => {
      const text = readFileSync(path.join(ROOT, rel), "utf8")
      return /^\s*["']use client["']/.test(text)
    })
    expect(clientFiles.length).toBeGreaterThan(0)
    const seen = new Set<string>()
    const stack = [...clientFiles]
    const hits: string[] = []
    while (stack.length > 0) {
      const rel = stack.pop()!
      if (seen.has(rel)) continue
      seen.add(rel)
      const text = readFileSync(path.join(ROOT, rel), "utf8")
      if (text.includes("FIREBASE_SERVICE_ACCOUNT_JSON") || text.includes("platform/firebase/adminCredential")) {
        hits.push(rel)
      }
      for (const spec of importedSpecs(text)) {
        const next = resolveSpec(rel, spec)
        if (next) stack.push(next)
      }
    }
    expect(hits).toEqual([])
  })
})

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(path.join(ROOT, dir))) {
      if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue
      const rel = `${dir}/${name}`
      const full = path.join(ROOT, rel)
      if (statSync(full).isDirectory()) walk(rel)
      else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(rel)
    }
  }
  for (const dir of ["app", "components", "lib", "platform"]) walk(dir)
  return out
}

function importedSpecs(text: string): string[] {
  const specs: string[] = []
  const re = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g
  for (const match of text.matchAll(re)) specs.push(match[1])
  return specs
}

function resolveSpec(fromRel: string, spec: string): string | null {
  if (spec.startsWith("node:") || (!spec.startsWith(".") && !spec.startsWith("@/"))) return null
  const base = spec.startsWith("@/")
    ? path.join(ROOT, spec.slice(2))
    : path.resolve(ROOT, path.dirname(fromRel), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    try {
      if (statSync(candidate).isFile()) return path.relative(ROOT, candidate)
    } catch {
      // try the next suffix
    }
  }
  return null
}
