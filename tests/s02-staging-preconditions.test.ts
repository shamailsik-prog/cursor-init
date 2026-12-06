/**
 * S-02 staging preconditions. Local checks only: no terraform apply, psql,
 * firebase deploy, or next build. Live apply stays refused. READY and ACTIVE
 * are read from gcloud. A forged state file does not skip a check.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")
const GROUPS = [
  "idempotency_keys",
  "idempotency_effects",
  "rate_limits",
  "second_actor_approval_rates",
  "second_actor_approvals",
  "conflict_index_breaks",
  "counters",
  "whatsapp_outbound_keys",
  "upload_sessions",
]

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

function installGcloud(mode: "ready" | "creating" | "missing-api"): { bin: string; marker: string } {
  const bin = mkdtempSync(path.join(tmpdir(), "s02-gcloud-"))
  const marker = path.join(bin, "called")
  const groups = JSON.stringify(GROUPS)
  const body = `#!/usr/bin/env python3
import json, pathlib, sys
path = pathlib.Path(${JSON.stringify(marker)})
path.write_text((path.read_text() if path.exists() else "") + " ".join(sys.argv[1:]) + "\\n")
args = sys.argv[1:]
mode = ${JSON.stringify(mode)}
if "describe" in args:
    if mode == "missing-api":
        sys.stderr.write("not found\\n")
        sys.exit(1)
    sys.stdout.write("api\\n")
    sys.exit(0)
if "indexes" in args and "list" in args:
    state = "CREATING" if mode == "creating" else "READY"
    json.dump([{"state": state} for _ in range(60)], sys.stdout)
    sys.exit(0)
if "ttls" in args and "list" in args:
    state = "CREATING" if mode == "creating" else "ACTIVE"
    rows = []
    for group in json.loads(${JSON.stringify(groups)}):
        rows.append({
            "name": f"projects/p/databases/(default)/collectionGroups/{group}/fields/expiresAt",
            "state": state,
        })
    json.dump(rows, sys.stdout)
    sys.exit(0)
sys.stderr.write("unexpected gcloud\\n")
sys.exit(99)
`
  writeFileSync(path.join(bin, "gcloud"), body)
  spawnSync("chmod", ["+x", path.join(bin, "gcloud")])
  return { bin, marker }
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
  it("reads live READY and ACTIVE state and refuses apply even beside --check", () => {
    const ready = installGcloud("ready")
    const checked = run("scripts/apply-firestore-ttl.sh", ["--check", "--project", "sikander-legal-os-stg"], {
      PATH: `${ready.bin}:${process.env.PATH}`,
    })
    expect(checked.status, checked.text).toBe(0)
    expect(checked.text).toContain("second_actor_approvals")
    expect(checked.text).toContain("second_actor_approval_rates")
    expect(checked.text).toContain("rate_limits")
    expect(checked.text).toContain("expiresAt")
    expect(checked.text).toContain("READY")
    expect(checked.text).toContain("ACTIVE")
    expect(readFileSync(ready.marker, "utf8")).toContain("indexes")

    const creating = installGcloud("creating")
    const blocked = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${creating.bin}:${process.env.PATH}`,
    })
    expect(blocked.status, blocked.text).not.toBe(0)
    expect(blocked.text).toContain("not READY")
    expect(blocked.text).not.toContain("Traceback")

    const dryBin = installGcloud("ready")
    const dry = run("scripts/apply-firestore-ttl.sh", ["--dry-run"], {
      PATH: `${dryBin.bin}:${process.env.PATH}`,
    })
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("asia-south1")
    expect(dry.text).toContain("dry-run")
    expect(dry.text).toContain("--database='(default)'")
    expect(spawnSync("test", ["-f", dryBin.marker]).status).not.toBe(0)

    const applied = run("scripts/apply-firestore-ttl.sh", ["--apply", "--check"])
    expect(applied.status, applied.text).not.toBe(0)
    expect(applied.text).toContain("deploy hold is in force; refusing live apply")
    const flipped = run("scripts/apply-firestore-ttl.sh", ["--check", "--apply"])
    expect(flipped.status, flipped.text).not.toBe(0)
  })

  it("reports a missing TTL field without a KeyError", () => {
    const source = JSON.parse(readFileSync(path.join(ROOT, "infra/firestore-ttl-policies.json"), "utf8")) as {
      policies: Array<Record<string, string>>
    }
    delete source.policies[0]?.field
    const file = path.join(mkdtempSync(path.join(tmpdir(), "s02-ttl-gap-")), "policies.json")
    writeFileSync(file, JSON.stringify(source))
    const result = run("scripts/apply-firestore-ttl.sh", ["--check", "--policies", file])
    expect(result.status, result.text).not.toBe(0)
    expect(result.text).toContain("missing field")
    expect(result.text).not.toContain("KeyError")
    expect(result.text).not.toContain("Traceback")
  })
})

describe("asia-south1 load balancer", () => {
  it("describes the api function before the backend and refuses apply beside dry-run", () => {
    const ready = installGcloud("ready")
    const dry = run(
      "scripts/gclb-asia-south1.sh",
      ["--dry-run", "--domain", "lb.example.test", "--project", "sikander-legal-os-stg"],
      { PATH: `${ready.bin}:${process.env.PATH}` }
    )
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("asia-south1")
    expect(dry.text).toContain("serverless")
    expect(dry.text).toContain("https://lb.example.test")
    expect(dry.text).toContain("logging=backend log_config")
    expect(dry.text).toContain("cloud-armor=sikander-api-armor")
    expect(dry.text).toContain("provider=hashicorp/google")
    expect(dry.text).toContain("dns:")
    const describeAt = dry.text.indexOf("gcloud functions describe")
    const backendAt = dry.text.indexOf("gcloud compute backend-services create")
    expect(describeAt).toBeGreaterThanOrEqual(0)
    expect(backendAt).toBeGreaterThan(describeAt)

    const missing = installGcloud("missing-api")
    const refused = run("scripts/gclb-asia-south1.sh", ["--dry-run", "--project", "sikander-legal-os-stg"], {
      PATH: `${missing.bin}:${process.env.PATH}`,
    })
    expect(refused.status, refused.text).not.toBe(0)
    expect(refused.text).toContain("api function is not present")
    expect(refused.text).not.toContain("backend-services create")

    const applied = run("scripts/gclb-asia-south1.sh", ["--apply", "--dry-run", "--domain", "lb.example.test"])
    expect(applied.status, applied.text).not.toBe(0)
    expect(applied.text).toContain("deploy hold is in force; refusing live apply")
  })
})

describe("staging deploy runbook order", () => {
  it("ignores a forged state file and refuses apply beside dry-run", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-forged-")), "state.json")
    writeFileSync(
      state,
      JSON.stringify({
        "terraform-stage-1": { status: "passed" },
        "pg-roles": { status: "passed" },
        env: { status: "passed" },
        preflight: { status: "passed" },
        firestore: { status: "passed" },
        functions: { status: "passed" },
        "load-balancer": { status: "passed" },
        "vercel-build": { status: "passed" },
      })
    )
    const forged = run("scripts/staging-deploy-runbook.sh", ["--step", "vercel-build", "--state", state])
    expect(forged.status, forged.text).not.toBe(0)
    expect(forged.text).toContain("SIKANDER_PERSISTENCE_MODE")

    const hold = run("scripts/staging-deploy-runbook.sh", [
      "--apply",
      "--dry-run",
      "--step",
      "terraform-stage-1",
      "--state",
      state,
    ])
    expect(hold.status, hold.text).not.toBe(0)
    expect(hold.text).toContain("deploy hold is in force; refusing live apply")
  })

  it("runs terraform stage 1, pg roles, env, preflight, firestore, functions, then the load balancer", () => {
    const ready = installGcloud("ready")
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-order-")), "state.json")
    const result = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "vercel-build", "--state", state, "--project", "sikander-legal-os-stg", "--profile", "staging"],
      { ...ENV_OK, PATH: `${ready.bin}:${process.env.PATH}` }
    )
    expect(result.status, result.text).toBe(0)
    const steps = [
      "terraform-stage-1",
      "pg-roles",
      "env",
      "preflight",
      "firestore",
      "functions",
      "load-balancer",
      "vercel-build",
    ]
    let at = -1
    for (const step of steps) {
      const idx = result.text.indexOf(`recorded step ${step}`)
      expect(idx, result.text).toBeGreaterThan(at)
      at = idx
    }
    expect(result.text.indexOf("functions deploy is before the load balancer")).toBeLessThan(
      result.text.indexOf("gcloud compute backend-services create")
    )
    expect(result.text).toContain("READY")
    expect(result.text).toContain("ACTIVE")
    expect(result.text).not.toContain("012")
  }, 60_000)

  it("checks every allowed origin, not only the first", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "s02-origins-"))
    const badSecond = path.join(dir, "bad-second.env")
    const badFirst = path.join(dir, "bad-first.env")
    const good = path.join(dir, "good.env")
    const base = [
      "SIKANDER_DEPLOY_PROFILE=staging",
      "SIKANDER_INGRESS_SETTINGS=ALLOW_INTERNAL_AND_GCLB",
      "TRUSTED_PROXY_HOPS=1",
    ]
    writeFileSync(badSecond, [...base, "SIKANDER_CONSOLE_ALLOWED_ORIGINS=https://ok.example,http://bad.example"].join("\n"))
    writeFileSync(badFirst, [...base, "SIKANDER_CONSOLE_ALLOWED_ORIGINS=http://bad.example,https://ok.example"].join("\n"))
    writeFileSync(good, [...base, "SIKANDER_CONSOLE_ALLOWED_ORIGINS=https://ok.example,https://also.example"].join("\n"))
    const state = path.join(dir, "state.json")
    const second = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "env", "--state", state, "--functions-env", badSecond, "--profile", "staging"],
      ENV_OK
    )
    expect(second.status, second.text).not.toBe(0)
    expect(second.text).toContain("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    expect(second.text).not.toContain("http://bad.example")
    const first = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "env", "--state", path.join(dir, "state-first.json"), "--functions-env", badFirst, "--profile", "staging"],
      ENV_OK
    )
    expect(first.status, first.text).not.toBe(0)
    const passed = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "env", "--state", path.join(dir, "state-good.json"), "--functions-env", good, "--profile", "staging"],
      ENV_OK
    )
    expect(passed.status, passed.text).toBe(0)
  })

  it("accepts the production profile and project parameters", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-prod-")), "state.json")
    const result = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "env", "--state", state, "--project", "sikander-legal-os-prod", "--profile", "production"],
      ENV_OK
    )
    expect(result.status, result.text).toBe(0)
    expect(result.text).toContain("recorded step env")
  })

  it("refuses the env step when persistence is unset or auth mode is insecure-dev, without printing secret material", () => {
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-env-")), "state.json")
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
    const ready = installGcloud("ready")
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-web-")), "state.json")
    const bad = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "vercel-build", "--state", state, "--project", "sikander-legal-os-stg", "--profile", "staging"],
      {
        ...ENV_OK,
        PATH: `${ready.bin}:${process.env.PATH}`,
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
        SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      }
    )
    expect(bad.status, bad.text).not.toBe(0)
    expect(bad.text).not.toContain("http://lb.example.test")
  }, 60_000)
})
