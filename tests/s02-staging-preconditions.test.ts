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
import { convertCopyPlanDigest } from "@/platform/persistence/convertCopyBackfill"
import { planRestrictedRowLabelBackfill, restrictedLabelPlanDigest, RESTRICTED_ROW_COLLECTIONS } from "@/platform/persistence/restrictedRowLabelBackfill"
import { writeConvertCopyMarker, type ConvertCopyMarker } from "../scripts/lib/convertCopyBackfillMarker"
import { currentMarkerBinding } from "../scripts/lib/deployMarkerBinding"
import { writeRestrictedLabelMarker, type RestrictedLabelMarker } from "../scripts/lib/restrictedRowLabelBackfillTarget"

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
            "ttlConfig": {"state": state},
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

function labelMarker(projectId: string, kind: RestrictedLabelMarker["kind"], pending: number, mode: RestrictedLabelMarker["mode"] = "project"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "s02-marker-"))
  const file = path.join(dir, "marker.json")
  const byCollection = Object.fromEntries(
    RESTRICTED_ROW_COLLECTIONS.map((name) => [name, { change: 0, alreadyLabeled: 0, skipped: 0 }])
  ) as RestrictedLabelMarker["byCollection"]
  const marker: RestrictedLabelMarker = {
    kind,
    mode,
    projectId,
    pending,
    written: 0,
    skipped: 0,
    unlabeled: 0,
    batches: kind === "restricted-row-label-apply" ? 1 : 0,
    byCollection,
    ...currentMarkerBinding(
      restrictedLabelPlanDigest(
        planRestrictedRowLabelBackfill({ matters: [], matterMembers: [], followUps: [], intimations: [] })
      )
    ),
  }
  writeRestrictedLabelMarker(file, marker)
  return file
}

function convertMarker(
  projectId: string,
  pending = 0,
  blocked = 0,
  mode: ConvertCopyMarker["mode"] = "project"
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "s02-convert-marker-"))
  const file = path.join(dir, "convert.json")
  writeConvertCopyMarker(file, {
    kind: "convert-copy-verify",
    mode,
    projectId,
    pending,
    written: 0,
    blocked,
    left: 0,
    batches: 0,
    ...currentMarkerBinding(convertCopyPlanDigest({ stamps: [], alreadySet: [], left: [], blocked: [] })),
  })
  return file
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

  it("rejects live index and TTL states that are not exactly READY and ACTIVE", () => {
    function stub(indexes: unknown, ttls: unknown, exitCode = 0): { bin: string; marker: string } {
      const bin = mkdtempSync(path.join(tmpdir(), "s02-ttl-live-"))
      const marker = path.join(bin, "called")
      const body = `#!/usr/bin/env python3
import pathlib, sys
path = pathlib.Path(${JSON.stringify(marker)})
path.write_text((path.read_text() if path.exists() else "") + " ".join(sys.argv[1:]) + "\\n")
args = sys.argv[1:]
if "indexes" in args and "list" in args:
    sys.stdout.write(${JSON.stringify(JSON.stringify(indexes))})
    sys.exit(${exitCode})
if "ttls" in args and "list" in args:
    sys.stdout.write(${JSON.stringify(JSON.stringify(ttls))})
    sys.exit(${exitCode})
sys.stderr.write("unexpected gcloud\\n")
sys.exit(99)
`
      writeFileSync(path.join(bin, "gcloud"), body)
      spawnSync("chmod", ["+x", path.join(bin, "gcloud")])
      return { bin, marker }
    }
    const readyRow = (state: string) => ({ state })
    const ttlRow = (group: string, field: string, state: string) => ({
      name: `projects/p/databases/(default)/collectionGroups/${group}/fields/${field}`,
      ttlConfig: { state },
    })
    const active = GROUPS.map((group) => ttlRow(group, "expiresAt", "ACTIVE"))

    const short = stub(Array.from({ length: 59 }, () => readyRow("READY")), active)
    const shortRun = run("scripts/apply-firestore-ttl.sh", ["--check"], { PATH: `${short.bin}:${process.env.PATH}` })
    expect(shortRun.status, shortRun.text).not.toBe(0)
    expect(shortRun.text).not.toContain("composite indexes READY")

    const notReady = stub(
      [...Array.from({ length: 59 }, () => readyRow("READY")), readyRow("NOT_READY")],
      active
    )
    const notReadyRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${notReady.bin}:${process.env.PATH}`,
    })
    expect(notReadyRun.status, notReadyRun.text).not.toBe(0)
    expect(notReadyRun.text).toContain("not READY")

    const lower = stub(Array.from({ length: 60 }, () => readyRow("ready")), active)
    const lowerRun = run("scripts/apply-firestore-ttl.sh", ["--check"], { PATH: `${lower.bin}:${process.env.PATH}` })
    expect(lowerRun.status, lowerRun.text).not.toBe(0)
    expect(lowerRun.text).toContain("not READY")

    const inactive = stub(
      Array.from({ length: 60 }, () => readyRow("READY")),
      active.map((row, index) => (index === 0 ? { ...row, ttlConfig: { state: "INACTIVE" } } : row))
    )
    const inactiveRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${inactive.bin}:${process.env.PATH}`,
    })
    expect(inactiveRun.status, inactiveRun.text).not.toBe(0)
    expect(inactiveRun.text).toContain("TTL record state is unknown")
    expect(inactiveRun.text).not.toContain("ttl policies ACTIVE")
    expect(inactiveRun.text).not.toContain("Traceback")

    const missingGroup = stub(
      Array.from({ length: 60 }, () => readyRow("READY")),
      active.filter((row) => !String(row.name).includes("rate_limits"))
    )
    const missingGroupRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${missingGroup.bin}:${process.env.PATH}`,
    })
    expect(missingGroupRun.status, missingGroupRun.text).not.toBe(0)
    expect(missingGroupRun.text).toContain("not ACTIVE")

    const wrongField = stub(
      Array.from({ length: 60 }, () => readyRow("READY")),
      active.map((row) =>
        String(row.name).includes("rate_limits") ? ttlRow("rate_limits", "createdAt", "ACTIVE") : row
      )
    )
    const wrongFieldRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${wrongField.bin}:${process.env.PATH}`,
    })
    expect(wrongFieldRun.status, wrongFieldRun.text).not.toBe(0)
    expect(wrongFieldRun.text).toContain("not ACTIVE")

    const missingState = stub(Array.from({ length: 60 }, () => ({})), active)
    const missingStateRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${missingState.bin}:${process.env.PATH}`,
    })
    expect(missingStateRun.status, missingStateRun.text).not.toBe(0)
    expect(missingStateRun.text).toContain("missing state")
    expect(missingStateRun.text).not.toContain("KeyError")
    expect(missingStateRun.text).not.toContain("Traceback")

    const failed = stub(Array.from({ length: 60 }, () => readyRow("READY")), active, 1)
    const failedRun = run("scripts/apply-firestore-ttl.sh", ["--check"], {
      PATH: `${failed.bin}:${process.env.PATH}`,
    })
    expect(failedRun.status, failedRun.text).not.toBe(0)
    expect(failedRun.text).toContain("gcloud failed")
    expect(failedRun.text).not.toContain("composite indexes READY")

    const policies = JSON.parse(readFileSync(path.join(ROOT, "infra/firestore-ttl-policies.json"), "utf8")) as {
      database?: string
    }
    policies.database = "(other)"
    const policiesFile = path.join(mkdtempSync(path.join(tmpdir(), "s02-ttl-db-")), "policies.json")
    writeFileSync(policiesFile, JSON.stringify(policies))
    const otherDb = stub(Array.from({ length: 60 }, () => readyRow("READY")), active)
    const otherDbRun = run("scripts/apply-firestore-ttl.sh", ["--check", "--policies", policiesFile], {
      PATH: `${otherDb.bin}:${process.env.PATH}`,
    })
    expect(otherDbRun.status, otherDbRun.text).toBe(0)
    expect(readFileSync(otherDb.marker, "utf8")).toContain("--database=(other)")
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

  it("reads the terraform plan JSON and ignores a log_config string that is not the planned block", () => {
    const bin = mkdtempSync(path.join(tmpdir(), "s02-tf-"))
    const planFile = path.join(bin, "plan.json")
    const resource = (type: string, values: Record<string, unknown>) => ({ type, name: "api", values })
    const plan = {
      configuration: {
        provider_config: {
          google: { full_name: "registry.terraform.io/hashicorp/google", version_constraint: "6.50.0" },
        },
        root_module: {
          resources: [
            {
              type: "google_compute_backend_service",
              name: "api",
              expressions: { security_policy: { references: ["google_compute_security_policy.api.id"] } },
            },
            {
              type: "google_compute_security_policy",
              name: "api",
              expressions: {
                rule: [
                  {
                    match: [{ expr: [{ expression: { constant_value: "evaluatePreconfiguredWaf('xss-v33-stable')" } }] }],
                  },
                ],
              },
            },
            { type: "google_compute_region_network_endpoint_group", name: "api", expressions: {} },
            { type: "google_compute_global_forwarding_rule", name: "api", expressions: {} },
            { type: "google_compute_global_address", name: "api", expressions: {} },
            { type: "google_compute_url_map", name: "api", expressions: {} },
            { type: "google_compute_managed_ssl_certificate", name: "api", expressions: {} },
            { type: "google_compute_target_https_proxy", name: "api", expressions: {} },
          ],
        },
      },
      planned_values: {
        root_module: {
          resources: [
            resource("google_compute_backend_service", {
              name: "sikander-api-backend",
              description: "log_config sample_rate security_policy",
              load_balancing_scheme: "EXTERNAL_MANAGED",
            }),
            resource("google_compute_security_policy", { name: "sikander-api-armor" }),
            resource("google_compute_region_network_endpoint_group", {
              name: "sikander-api-neg",
              network_endpoint_type: "SERVERLESS",
              region: "asia-south1",
              cloud_run: [{ service: "api" }],
            }),
            resource("google_compute_global_forwarding_rule", {
              name: "sikander-api-https",
              port_range: "443",
              load_balancing_scheme: "EXTERNAL_MANAGED",
            }),
            resource("google_compute_global_address", { name: "sikander-api-lb-ip" }),
            resource("google_compute_url_map", { name: "sikander-api-url-map" }),
            resource("google_compute_managed_ssl_certificate", { name: "sikander-api-cert" }),
            resource("google_compute_target_https_proxy", { name: "sikander-api-https-proxy" }),
          ],
        },
      },
    }
    writeFileSync(planFile, JSON.stringify(plan))
    writeFileSync(
      path.join(bin, "terraform"),
      `#!/usr/bin/env python3
import pathlib, sys
if "show" in sys.argv:
    sys.stdout.write(pathlib.Path(${JSON.stringify(planFile)}).read_text())
    sys.exit(0)
sys.exit(0)
`
    )
    spawnSync("chmod", ["+x", path.join(bin, "terraform")])
    const ready = installGcloud("ready")
    const refused = run("scripts/gclb-asia-south1.sh", ["--dry-run", "--project", "sikander-legal-os-stg"], {
      PATH: `${bin}:${ready.bin}:${process.env.PATH}`,
    })
    expect(refused.status, refused.text).not.toBe(0)
    expect(refused.text).toContain("no request logging")
    expect(refused.text).not.toContain("backend-services create")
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

  it("runs terraform stage 1, pg roles, env, preflight, firestore, then both backfills before the rules step", () => {
    const ready = installGcloud("ready")
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-order-")), "state.json")
    const marker = labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 0)
    const convert = convertMarker("sikander-legal-os-stg")
    const result = run(
      "scripts/staging-deploy-runbook.sh",
      [
        "--step",
        "convert-copies-verify",
        "--state",
        state,
        "--project",
        "sikander-legal-os-stg",
        "--profile",
        "staging",
        "--confirm",
        "sikander-legal-os-stg",
        "--marker",
        marker,
        "--convert-marker",
        convert,
      ],
      { ...ENV_OK, PATH: `${ready.bin}:${process.env.PATH}` }
    )
    expect(result.status, result.text).toBe(0)
    const steps = [
      "terraform-stage-1",
      "pg-roles",
      "env",
      "preflight",
      "firestore",
      "restricted-labels-dry-run",
      "restricted-labels-apply",
      "restricted-labels-verify",
      "convert-copies-dry-run",
      "convert-copies-apply",
      "convert-copies-verify",
    ]
    let at = -1
    for (const step of steps) {
      const idx = result.text.indexOf(`recorded step ${step}`)
      expect(idx, result.text).toBeGreaterThan(at)
      at = idx
    }
    expect(result.text).not.toContain("firestore:rules")
    expect(result.text).not.toContain("012")
    const script = readFileSync(path.join(ROOT, "scripts/staging-deploy-runbook.sh"), "utf8")
    const later = ["firestore-rules", "functions", "load-balancer", "vercel-build"]
    let sourceAt = script.indexOf("convert-copies-verify)")
    for (const step of later) {
      const idx = script.indexOf(`${step})`, sourceAt)
      expect(idx, step).toBeGreaterThan(sourceAt)
      sourceAt = idx
    }
    expect(script.indexOf("functions deploy is before the load balancer")).toBeGreaterThan(script.indexOf("functions)"))
    expect(script.indexOf("functions deploy is before the load balancer")).toBeLessThan(script.indexOf("load-balancer)"))
  }, 180_000)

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

  it("rejects a production console origin on an example host and accepts the production console origin", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "s02-prod-"))
    const prodEnv = readFileSync(path.join(ROOT, "functions/.env.sikander-legal-os-prod"), "utf8")
    expect(prodEnv).toContain("SIKANDER_CONSOLE_ALLOWED_ORIGINS=https://legalos.nhslegal.com")
    expect(prodEnv).not.toContain("console.example")
    const stagingEnv = readFileSync(path.join(ROOT, "functions/.env.sikander-legal-os-stg"), "utf8")
    expect(stagingEnv).not.toContain("nhslegal.com")
    const accepted = run(
      "scripts/staging-deploy-runbook.sh",
      [
        "--step",
        "env",
        "--state",
        path.join(dir, "state-accepted.json"),
        "--project",
        "sikander-legal-os-prod",
        "--profile",
        "production",
      ],
      ENV_OK
    )
    expect(accepted.status, accepted.text).toBe(0)
    expect(accepted.text).toContain("recorded step env")
    expect(accepted.text).not.toContain("legalos.nhslegal.com")
    expect(accepted.text).not.toContain("console.example")

    const base = [
      "SIKANDER_DEPLOY_PROFILE=production",
      "SIKANDER_INGRESS_SETTINGS=ALLOW_INTERNAL_AND_GCLB",
      "TRUSTED_PROXY_HOPS=1",
    ]
    for (const origin of ["https://console.example", "https://foo.example", "https://console.example.com"]) {
      const file = path.join(dir, `${origin.replace(/[^a-z]/g, "")}.env`)
      writeFileSync(file, [...base, `SIKANDER_CONSOLE_ALLOWED_ORIGINS=${origin}`].join("\n"))
      const refused = run(
        "scripts/staging-deploy-runbook.sh",
        ["--step", "env", "--state", path.join(dir, "state-refused.json"), "--functions-env", file, "--profile", "prod"],
        ENV_OK
      )
      expect(refused.status, refused.text).not.toBe(0)
      expect(refused.text).not.toContain(origin)
    }
    const good = path.join(dir, "good.env")
    writeFileSync(good, [...base, "SIKANDER_CONSOLE_ALLOWED_ORIGINS=https://console.sikander.law"].join("\n"))
    const passed = run(
      "scripts/staging-deploy-runbook.sh",
      [
        "--step",
        "env",
        "--state",
        path.join(dir, "state-good.json"),
        "--functions-env",
        good,
        "--project",
        "sikander-legal-os-prod",
        "--profile",
        "production",
      ],
      ENV_OK
    )
    expect(passed.status, passed.text).toBe(0)
    expect(passed.text).toContain("recorded step env")

    const runbook = readFileSync(path.join(ROOT, "docs/deploy/RELEASE_RUNBOOK.md"), "utf8")
    expect(runbook).toContain("https://api.nhslegal.com")
    expect(runbook).toContain("https://legalos.nhslegal.com")
    expect(runbook).toContain("cname.vercel-dns.com")
    expect(runbook).toContain("api-stg.nhslegal.com")
    expect(runbook).toContain("legalos-stg.nhslegal.com")
    const example = readFileSync(path.join(ROOT, "infra/terraform/stage2/production.tfvars.example"), "utf8")
    expect(example).toContain('domain     = "api.nhslegal.com"')
    expect(example).not.toContain("api-stg.nhslegal.com")
    expect(example).not.toContain("legalos-stg.nhslegal.com")
    const stage2 = [
      readFileSync(path.join(ROOT, "infra/terraform/stage2/variables.tf"), "utf8"),
      readFileSync(path.join(ROOT, "infra/terraform/stage2/loadbalancer.tf"), "utf8"),
    ].join("\n")
    expect(stage2).toContain("api.nhslegal.com")
    expect(stage2).not.toContain("api-stg.nhslegal.com")
    expect(stage2).not.toContain("legalos-stg.nhslegal.com")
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
    const marker = labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 0)
    const convert = convertMarker("sikander-legal-os-stg")
    const bad = run(
      "scripts/staging-deploy-runbook.sh",
      [
        "--step",
        "vercel-build",
        "--state",
        state,
        "--project",
        "sikander-legal-os-stg",
        "--profile",
        "staging",
        "--confirm",
        "sikander-legal-os-stg",
        "--marker",
        marker,
        "--convert-marker",
        convert,
      ],
      {
        ...ENV_OK,
        PATH: `${ready.bin}:${process.env.PATH}`,
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
        SIKANDER_FUNCTIONS_API_BASE_URL: "http://lb.example.test",
      }
    )
    expect(bad.status, bad.text).not.toBe(0)
    expect(bad.text).not.toContain("http://lb.example.test")
  }, 180_000)
})

describe("restricted-row label steps before rules deploy", () => {
  function chain(step: string, extra: string[] = [], project = "sikander-legal-os-stg") {
    const ready = installGcloud("ready")
    const bin = mkdtempSync(path.join(tmpdir(), "s02-label-bin-"))
    const called = path.join(bin, "called")
    writeFileSync(path.join(bin, "npm"), "#!/bin/sh\necho npm >> \"$CALLED\"\nexit 99\n")
    writeFileSync(path.join(bin, "firebase"), "#!/bin/sh\necho firebase >> \"$CALLED\"\nexit 99\n")
    spawnSync("chmod", ["+x", path.join(bin, "npm"), path.join(bin, "firebase")])
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-label-")), "state.json")
    const result = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", step, "--state", state, "--project", project, "--profile", "staging", ...extra],
      { ...ENV_OK, PATH: `${bin}:${ready.bin}:${process.env.PATH}`, CALLED: called }
    )
    return { ...result, called }
  }

  it("refuses apply without the operator confirmation and refuses rules without a marker", () => {
    const apply = chain("restricted-labels-apply")
    expect(apply.status, apply.text).not.toBe(0)
    expect(apply.text).toContain("operator confirmation")
    expect(apply.text).not.toContain("restricted-row label apply (not executed)")
    expect(spawnSync("test", ["-f", apply.called]).status).not.toBe(0)

    const rules = chain("firestore-rules", ["--confirm", "sikander-legal-os-stg"])
    expect(rules.status, rules.text).not.toBe(0)
    expect(rules.text).toContain("marker refused: missing")
    expect(rules.text).not.toContain("firestore:rules")
    expect(spawnSync("test", ["-f", rules.called]).status).not.toBe(0)

    const ready = installGcloud("ready")
    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-emulator-host-")), "state.json")
    const hosted = run(
      "scripts/staging-deploy-runbook.sh",
      [
        "--step",
        "firestore-rules",
        "--state",
        state,
        "--project",
        "sikander-legal-os-stg",
        "--confirm",
        "sikander-legal-os-stg",
        "--profile",
        "staging",
        "--marker",
        labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 0),
        "--convert-marker",
        convertMarker("sikander-legal-os-stg"),
      ],
      { ...ENV_OK, PATH: `${ready.bin}:${process.env.PATH}`, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" }
    )
    expect(hosted.status, hosted.text).not.toBe(0)
    expect(hosted.text).toContain("marker refused: emulator")
    expect(hosted.text).not.toContain("re-dry-run is 0")
    expect(hosted.text).not.toContain("firestore:rules")
  }, 180_000)

  it("refuses a pending verification, an emulator marker, the wrong project, and a forged state file", () => {
    const pending = labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 4)
    const pendingRun = chain("firestore-rules", ["--confirm", "sikander-legal-os-stg", "--marker", pending])
    expect(pendingRun.status, pendingRun.text).not.toBe(0)
    expect(pendingRun.text).toContain("marker refused: pending")
    expect(pendingRun.text).not.toContain("firestore:rules")

    const emulator = labelMarker("sikander-legal-os-stg", "restricted-row-label-apply", 0, "emulator")
    const emulatorRun = chain("firestore-rules", ["--confirm", "sikander-legal-os-stg", "--marker", emulator])
    expect(emulatorRun.status, emulatorRun.text).not.toBe(0)
    expect(emulatorRun.text).toContain("marker refused: mode")

    const other = labelMarker("sikander-legal-os-prod", "restricted-row-label-apply", 0)
    const otherRun = chain("firestore-rules", ["--confirm", "sikander-legal-os-stg", "--marker", other])
    expect(otherRun.status, otherRun.text).not.toBe(0)
    expect(otherRun.text).toContain("marker refused: project")

    const state = path.join(mkdtempSync(path.join(tmpdir(), "s02-forged-rules-")), "state.json")
    writeFileSync(state, JSON.stringify({ "firestore-rules": { status: "passed" }, "restricted-labels-apply": { status: "passed" } }))
    const ready = installGcloud("ready")
    const forged = run(
      "scripts/staging-deploy-runbook.sh",
      ["--step", "firestore-rules", "--state", state, "--project", "sikander-legal-os-stg", "--confirm", "sikander-legal-os-stg", "--profile", "staging"],
      { ...ENV_OK, PATH: `${ready.bin}:${process.env.PATH}` }
    )
    expect(forged.status, forged.text).not.toBe(0)
    expect(forged.text).toContain("marker refused: missing")
  }, 180_000)

  it("refuses a zero-pending file until the live re-run reports pending 0, and refuses production or an unknown project", () => {
    const clear = labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 0)
    const convert = convertMarker("sikander-legal-os-stg")
    const passed = chain("firestore-rules", ["--marker", clear, "--convert-marker", convert])
    expect(passed.status, passed.text).not.toBe(0)
    expect(passed.text).toContain("credential")
    expect(passed.text).not.toContain("re-dry-run is 0")
    expect(passed.text).not.toContain("firestore:rules")
    expect(passed.text).not.toContain("operator confirmation")
    expect(passed.text.indexOf("restricted-labels-dry-run")).toBeLessThan(passed.text.indexOf("restricted-labels-apply"))

    const convertPending = convertMarker("sikander-legal-os-stg", 2)
    const convertPendingRun = chain("firestore-rules", [
      "--confirm",
      "sikander-legal-os-stg",
      "--marker",
      clear,
      "--convert-marker",
      convertPending,
    ])
    expect(convertPendingRun.status, convertPendingRun.text).not.toBe(0)
    expect(convertPendingRun.text).toContain("convert backfill marker refused: pending")
    expect(convertPendingRun.text).not.toContain("firestore:rules")
    expect(spawnSync("test", ["-f", passed.called]).status).not.toBe(0)

    const prodEnv = path.join(mkdtempSync(path.join(tmpdir(), "s02-prod-env-")), "prod.env")
    writeFileSync(
      prodEnv,
      [
        "SIKANDER_DEPLOY_PROFILE=production",
        "SIKANDER_INGRESS_SETTINGS=ALLOW_INTERNAL_AND_GCLB",
        "TRUSTED_PROXY_HOPS=1",
        "SIKANDER_CONSOLE_ALLOWED_ORIGINS=https://console.sikander.law",
      ].join("\n")
    )
    const production = chain(
      "restricted-labels-dry-run",
      ["--profile", "production", "--functions-env", prodEnv],
      "sikander-legal-os-prod"
    )
    expect(production.status, production.text).not.toBe(0)
    expect(production.text).toContain("production project refused")

    const allowed = chain(
      "restricted-labels-dry-run",
      ["--profile", "production", "--functions-env", prodEnv, "--allow-production"],
      "sikander-legal-os-prod"
    )
    expect(allowed.status, allowed.text).toBe(0)
    expect(allowed.text).toContain("--allow-production")

    const unknown = chain(
      "restricted-labels-dry-run",
      ["--functions-env", path.join(ROOT, "functions/.env.sikander-legal-os-stg")],
      "sikander-legal-os-stg-evil"
    )
    expect(unknown.status, unknown.text).not.toBe(0)
    expect(unknown.text).toContain("project-id")
    expect(unknown.text).not.toContain("restricted-row label dry-run")
  }, 180_000)

  it("P0 and A2: the rules step refuses a hand-written marker and a marker dated 2020", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "s02-attack-"))
    const handwrittenLabel = path.join(dir, "label.json")
    const handwrittenConvert = path.join(dir, "convert.json")
    writeFileSync(
      handwrittenLabel,
      JSON.stringify({
        kind: "restricted-row-label-verify",
        mode: "project",
        projectId: "sikander-legal-os-stg",
        pending: 0,
        written: 0,
        skipped: 0,
        unlabeled: 0,
        batches: 0,
      })
    )
    writeFileSync(
      handwrittenConvert,
      JSON.stringify({
        kind: "convert-copy-verify",
        mode: "project",
        projectId: "sikander-legal-os-stg",
        pending: 0,
        written: 0,
        blocked: 0,
        left: 0,
        batches: 0,
      })
    )
    const p0 = chain("firestore-rules", ["--marker", handwrittenLabel, "--convert-marker", handwrittenConvert])
    expect(p0.status, p0.text).not.toBe(0)
    expect(p0.text).toContain("marker refused: shape")
    expect(p0.text).not.toContain("re-dry-run is 0")
    expect(p0.text).not.toContain("firestore:rules")

    const dated = labelMarker("sikander-legal-os-stg", "restricted-row-label-verify", 0)
    const parsed = JSON.parse(readFileSync(dated, "utf8")) as { recordedAt: string }
    parsed.recordedAt = "2020-01-01T00:00:00.000Z"
    writeFileSync(dated, JSON.stringify(parsed))
    const convert = convertMarker("sikander-legal-os-stg")
    const a2 = chain("firestore-rules", ["--marker", dated, "--convert-marker", convert])
    expect(a2.status, a2.text).not.toBe(0)
    expect(a2.text).toContain("marker refused: age")
    expect(a2.text).not.toContain("re-dry-run is 0")
    expect(a2.text).not.toContain("firestore:rules")
  }, 180_000)
})
