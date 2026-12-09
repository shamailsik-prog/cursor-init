/**
 * Refusals for PROVISION_TARGET=supabase-staging. These do not connect.
 * The PG16 non-superuser proof is provision-roles-supabase-staging.pg.test.ts.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"

const SCRIPT = path.join(process.cwd(), "corpus_service/docker/postgres/provision-roles.sh")
const SECRET = "dsn-secret-not-for-stdout"
const KEY_MARKER = "BEGIN-PRIVATE-KEY-MARKER"
const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const

for (const key of PROVIDER_KEYS) delete process.env[key]

function dsn(host: string, query = ""): string {
  const base = `postgresql://postgres:${SECRET}@${host}:5432/legal_scraper`
  return query ? `${base}?${query}` : base
}

function run(env: Record<string, string>): { status: number; text: string } {
  const child: NodeJS.ProcessEnv = { ...process.env, ...env }
  for (const key of PROVIDER_KEYS) delete child[key]
  child.OPENAI_API_KEY = KEY_MARKER
  delete child.OPENAI_API_KEY
  const result = spawnSync("bash", [SCRIPT], { env: child, encoding: "utf8" })
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`
  return { status: result.status ?? 1, text }
}

function expectRefused(env: Record<string, string>, message: string): string {
  const result = run(env)
  expect(result.status, result.text).not.toBe(0)
  expect(result.text).toContain(message)
  expect(result.text.includes(SECRET)).toBe(false)
  expect(result.text.includes(KEY_MARKER)).toBe(false)
  expect(result.text.toLowerCase().includes("could not translate")).toBe(false)
  expect(result.text.toLowerCase().includes("connection refused")).toBe(false)
  return result.text
}

const staging = {
  PROVISION_TARGET: "supabase-staging",
  SIKANDER_DEPLOY_PROFILE: "staging",
  GCLOUD_PROJECT: "sikander-legal-os-stg",
  POSTGRES_USER: "postgres",
  APP_DB_USER: "corpus_app",
  MIGRATE_DB_USER: "corpus_migrate",
  PROVISION_DSN: dsn("db.legalosstaging.supabase.co"),
}

describe("supabase-staging provision refusals", () => {
  it("refuses a production deploy profile", () => {
    expectRefused(
      { ...staging, SIKANDER_DEPLOY_PROFILE: "production" },
      "supabase-staging mode is refused when the deploy profile is production",
    )
    expectRefused(
      { ...staging, SIKANDER_DEPLOY_PROFILE: " Production " },
      "supabase-staging mode is refused when the deploy profile is production",
    )
    expectRefused(
      { ...staging, SIKANDER_DEPLOY_PROFILE: "prod" },
      "supabase-staging mode is refused when the deploy profile is production",
    )
  })

  it("refuses the production project even when the profile says staging", () => {
    expectRefused(
      { ...staging, GCLOUD_PROJECT: "sikander-legal-os-prod" },
      "supabase-staging mode is refused for project sikander-legal-os-prod",
    )
    expectRefused(
      { ...staging, GOOGLE_CLOUD_PROJECT: "sikander-legal-os-prod" },
      "supabase-staging mode is refused for project sikander-legal-os-prod",
    )
    const leaked = expectRefused(
      {
        ...staging,
        FIREBASE_CONFIG: JSON.stringify({
          projectId: "sikander-legal-os-prod",
          private_key: KEY_MARKER,
        }),
      },
      "supabase-staging mode is refused for project sikander-legal-os-prod",
    )
    expect(leaked.includes(KEY_MARKER)).toBe(false)
  })

  it("refuses a non-Supabase host", () => {
    for (const host of ["127.0.0.1", "db.example.com", "supabase.co.evil.example", "localhost"]) {
      expectRefused(
        { ...staging, PROVISION_DSN: dsn(host) },
        "PROVISION_DSN host is not a Supabase host",
      )
    }
    expectRefused(
      { ...staging, PROVISION_DSN: dsn("db.legalosstaging.supabase.co", "host=127.0.0.1") },
      "PROVISION_DSN query must not set host",
    )
  })

  it("accepts a Supabase host shape only as far as the password check", () => {
    const text = expectRefused(
      staging,
      "supabase-staging mode needs APP_DB_PASSWORD and MIGRATE_DB_PASSWORD, or PROVISION_PASSWORD_OUT",
    )
    expect(text).not.toContain("host is not a Supabase host")
  })

  it("does not apply the staging refusal on the local superuser path", () => {
    const result = run({
      SIKANDER_DEPLOY_PROFILE: "production",
      GCLOUD_PROJECT: "sikander-legal-os-prod",
      PROVISION_DSN: dsn("127.0.0.1"),
    })
    expect(result.status).not.toBe(0)
    expect(result.text).toContain("POSTGRES_USER required")
    expect(result.text).not.toContain("supabase-staging mode is refused")
    expect(result.text.includes(SECRET)).toBe(false)
  })

  it("refuses an unknown target instead of falling through to the socket", () => {
    const text = expectRefused(
      { PROVISION_TARGET: "supabase", POSTGRES_USER: "postgres" },
      "PROVISION_TARGET must be unset or supabase-staging",
    )
    expect(text).not.toContain("POSTGRES_USER required")
  })
})
