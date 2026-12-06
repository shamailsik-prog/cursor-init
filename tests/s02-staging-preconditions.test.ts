/**
 * S-02 staging preconditions. Local checks only: no gcloud, firebase, psql,
 * terraform apply, or next build. Live apply stays refused.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")

function run(script: string, args: string[], env: NodeJS.ProcessEnv = {}): { status: number | null; text: string } {
  const result = spawnSync("bash", [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...env,
    },
    encoding: "utf8",
  })
  return { status: result.status, text: `${result.stdout ?? ""}\n${result.stderr ?? ""}` }
}

const ENV_OK: NodeJS.ProcessEnv = {
  SIKANDER_PERSISTENCE_MODE: "firestore",
  SIKANDER_AUTH_MODE: "firebase",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
  NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
  SIKANDER_DOCUMENT_OBJECT_BACKEND: "s3",
  SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY: "check-only",
  SIKANDER_FUNCTIONS_API_BASE_URL: "https://lb.example.test",
  NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "https://lb.example.test",
}

describe("Firestore TTL manifest", () => {
  it("checks all 9 policies, including ticket and rate expiresAt, without calling gcloud", () => {
    const bin = mkdtempSync(path.join(tmpdir(), "s02-ttl-"))
    writeFileSync(path.join(bin, "gcloud"), "#!/bin/sh\necho called > \"$HOME/gcloud-called\"\nexit 99\n")
    spawnSync("chmod", ["+x", path.join(bin, "gcloud")])
    const home = mkdtempSync(path.join(tmpdir(), "s02-ttl-home-"))
    const checked = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
    })
    expect(checked.status, checked.text).toBe(0)
    expect(checked.text).toContain("second_actor_approvals")
    expect(checked.text).toContain("second_actor_approval_rates")
    expect(checked.text).toContain("rate_limits")
    expect(checked.text).toContain("expiresAt")
    expect(checked.text).toMatch(/9/)

    const dry = run("scripts/apply-firestore-ttl.sh", ["--dry-run"], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
    })
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("asia-south1")
    expect(dry.text).toContain("dry-run")
    expect(dry.text).not.toContain("called")

    const applied = run("scripts/apply-firestore-ttl.sh", ["--apply"], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
    })
    expect(applied.status, applied.text).not.toBe(0)
    expect(applied.text).toContain("deploy hold is in force; refusing live apply")
  })
})

describe("asia-south1 load balancer", () => {
  it("dry-runs the HTTPS load balancer and refuses live apply", () => {
    const bin = mkdtempSync(path.join(tmpdir(), "s02-gclb-"))
    writeFileSync(path.join(bin, "gcloud"), "#!/bin/sh\nexit 99\n")
    writeFileSync(path.join(bin, "terraform"), "#!/bin/sh\nexit 99\n")
    spawnSync("chmod", ["+x", path.join(bin, "gcloud"), path.join(bin, "terraform")])
    const dry = run("scripts/gclb-asia-south1.sh", ["--dry-run", "--domain", "lb.example.test"], {
      PATH: `${bin}:${process.env.PATH}`,
    })
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("asia-south1")
    expect(dry.text).toContain("api")
    expect(dry.text).toContain("serverless")
    expect(dry.text).toContain("https://lb.example.test")
    expect(dry.text).toContain("dry-run")

    const applied = run("scripts/gclb-asia-south1.sh", ["--apply", "--domain", "lb.example.test"], {
      PATH: `${bin}:${process.env.PATH}`,
    })
    expect(applied.status, applied.text).not.toBe(0)
    expect(applied.text).toContain("deploy hold is in force; refusing live apply")
  })
})

describe("staging deploy runbook order", () => {
  it("refuses a step before the prior precondition has passed", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-state-")), "state.json")
    const early = run("scripts/staging-deploy-runbook.sh", ["--step", "ddl", "--state", state])
    expect(early.status, early.text).not.toBe(0)
    expect(early.text).toContain("refusing step ddl")
    expect(early.text).toContain("firestore")

    const skipped = run("scripts/staging-deploy-runbook.sh", ["--step", "vercel-build", "--state", state], ENV_OK)
    expect(skipped.status, skipped.text).not.toBe(0)
    expect(skipped.text).toContain("refusing step vercel-build")

    const hold = run("scripts/staging-deploy-runbook.sh", ["--step", "firestore", "--state", state, "--apply"])
    expect(hold.status, hold.text).not.toBe(0)
    expect(hold.text).toContain("deploy hold is in force; refusing live apply")
  })

  it("runs firestore, then DDL, then env, then the load balancer, then the Vercel build check", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-order-")), "state.json")
    const steps = ["firestore", "ddl", "env", "load-balancer", "vercel-build"] as const
    for (const step of steps) {
      const result = run("scripts/staging-deploy-runbook.sh", ["--step", step, "--state", state], ENV_OK)
      expect(result.status, result.text).toBe(0)
      expect(result.text).toContain(`recorded step ${step}`)
    }
    const again = run("scripts/staging-deploy-runbook.sh", ["--step", "load-balancer", "--state", state], ENV_OK)
    expect(again.status, again.text).toBe(0)
  })

  it("prints the DDL order and does not apply SQL", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-ddl-")), "state.json")
    run("scripts/staging-deploy-runbook.sh", ["--step", "firestore", "--state", state])
    const ddl = run("scripts/staging-deploy-runbook.sh", ["--step", "ddl", "--state", state])
    expect(ddl.status, ddl.text).toBe(0)
    const order = [
      "corpus_service/init.sql",
      "postgres/ddl/001_corpus_contract.sql",
      "postgres/ddl/003_corpus_publication.sql",
      "postgres/ddl/004_authority_read_views.sql",
      "postgres/ddl/005_research_reader.sql",
      "postgres/ddl/006_research_terms.sql",
      "postgres/ddl/007_classification_coverage.sql",
      "postgres/ddl/008_classification_inventory.sql",
      "postgres/ddl/002_platform.sql",
      "postgres/ddl/009_p6_master.sql",
      "postgres/ddl/010_p6_learners_flag.sql",
      "postgres/ddl/011_p6_actor_key.sql",
    ]
    let at = -1
    for (const file of order) {
      const idx = ddl.text.indexOf(file)
      expect(idx, file).toBeGreaterThan(at)
      at = idx
    }
    expect(ddl.text).not.toContain("012")
  })

  it("refuses the env step when persistence is unset or auth mode is insecure-dev, without printing secret material", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-env-")), "state.json")
    expect(run("scripts/staging-deploy-runbook.sh", ["--step", "firestore", "--state", state]).status).toBe(0)
    expect(run("scripts/staging-deploy-runbook.sh", ["--step", "ddl", "--state", state]).status).toBe(0)
    const missing = run("scripts/staging-deploy-runbook.sh", ["--step", "env", "--state", state], {
      SIKANDER_AUTH_MODE: "firebase",
    })
    expect(missing.status, missing.text).not.toBe(0)
    expect(missing.text).toContain("SIKANDER_PERSISTENCE_MODE")
    expect(missing.text).not.toContain("check-only")

    const insecure = run("scripts/staging-deploy-runbook.sh", ["--step", "env", "--state", state], {
      ...ENV_OK,
      SIKANDER_AUTH_MODE: "insecure-dev",
    })
    expect(insecure.status, insecure.text).not.toBe(0)
    expect(insecure.text).toContain("insecure-dev")
  })

  it("refuses the Vercel build step when the public URL is not https", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-web-")), "state.json")
    for (const step of ["firestore", "ddl", "env", "load-balancer"] as const) {
      expect(run("scripts/staging-deploy-runbook.sh", ["--step", step, "--state", state], ENV_OK).status).toBe(0)
    }
    const bad = run("scripts/staging-deploy-runbook.sh", ["--step", "vercel-build", "--state", state], {
      ...ENV_OK,
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
    })
    expect(bad.status, bad.text).not.toBe(0)
    expect(bad.text).not.toContain("http://lb.example.test")
  })
})
