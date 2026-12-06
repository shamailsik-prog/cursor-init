/**
 * Emulator proof for the restricted-row label stamp. Each test uses its own
 * project id on the emulator, so the operator script's full scan cannot see
 * another suite's rows. Refusal cases use a child process with no credentials.
 */
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { deleteApp, initializeApp, type App } from "firebase-admin/app"
import { getFirestore, type Firestore } from "firebase-admin/firestore"
import { assessRestrictedLabelMarker } from "../scripts/lib/restrictedRowLabelBackfillTarget"
import { HAS_AUTH_FIRESTORE_EMULATORS } from "./helpers/emulator-require"

const ROOT = path.resolve(__dirname, "..")

function cli(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(
    path.join(ROOT, "node_modules/.bin/tsx"),
    [path.join(ROOT, "scripts/backfill-restricted-row-labels.ts"), ...args],
    { cwd: ROOT, env, encoding: "utf8", timeout: 30_000 }
  )
  return { status: result.status, text: `${result.stdout ?? ""}\n${result.stderr ?? ""}` }
}

function childEnv(firestoreHost: string | undefined): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...(firestoreHost ? { FIRESTORE_EMULATOR_HOST: firestoreHost } : {}),
  }
}

describe.runIf(HAS_AUTH_FIRESTORE_EMULATORS)("restricted-row label backfill on the emulator", () => {
  const apps: App[] = []

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => deleteApp(app)))
  })

  function isolated(): { projectId: string; db: Firestore } {
    const projectId = `rlabel-${randomUUID().slice(0, 8)}`
    const app = initializeApp({ projectId }, projectId)
    apps.push(app)
    return { projectId, db: getFirestore(app) }
  }

  it("dry-run counts each collection and writes nothing, then apply is idempotent", async () => {
    const { projectId, db } = isolated()
    await db.collection("matters").doc("m-priv").set({ firmId: "firm-a", classification: "privileged" })
    await db.collection("matter_members").doc("open").set({ firmId: "firm-a", matterId: "m-priv" })
    await db.collection("follow_ups").doc("low").set({ firmId: "firm-a", matterId: "m-priv", classification: "internal" })
    await db.collection("propositions").doc("eq").set({ firmId: "firm-a", matterId: "m-priv", classification: "privileged" })
    const before = await db.collection("matter_members").doc("open").get()

    const dry = cli(["--project", projectId], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("collection matter_members change=1 alreadyLabeled=0 skipped=0")
    expect(dry.text).toContain("collection follow_ups change=1 alreadyLabeled=0 skipped=0")
    expect(dry.text).toContain("collection propositions change=0 alreadyLabeled=1 skipped=0")
    expect(dry.text).toContain("collection routing_queue change=0 alreadyLabeled=0 skipped=0")
    expect((await db.collection("matter_members").doc("open").get()).data()).toEqual(before.data())

    const marker = path.join(mkdtempSync(path.join(tmpdir(), "rlabel-emu-")), "marker.json")
    const applied = cli(["--project", projectId, "--apply", "--marker", marker], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(applied.status, applied.text).toBe(0)
    expect(applied.text).toContain("audit batch=1")
    expect((await db.collection("matter_members").doc("open").get()).data()?.classification).toBe("privileged")
    expect((await db.collection("follow_ups").doc("low").get()).data()?.classification).toBe("privileged")
    expect((await db.collection("propositions").doc("eq").get()).data()?.classification).toBe("privileged")
    expect(assessRestrictedLabelMarker(readFileSync(marker, "utf8"), projectId)).toEqual({ ok: false, reason: "mode" })

    const again = cli(["--project", projectId, "--apply"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(again.status, again.text).toBe(0)
    expect(again.text).toContain("written=0")
    expect(again.text).toContain("audit batch=0")
  }, 40_000)

  it("refuses a non-loopback host and an unknown project without credentials", () => {
    const hostile = cli(["--project", "sikander-legal-os-stg", "--apply", "--confirm", "sikander-legal-os-stg"], childEnv("203.0.113.9:8080"))
    expect(hostile.status, hostile.text).not.toBe(0)
    expect(hostile.text).toContain("loopback")

    const unknown = cli(["--project", "not-a-project"], childEnv(undefined))
    expect(unknown.status, unknown.text).not.toBe(0)
    expect(unknown.text).toContain("allowlist")
  }, 40_000)
})
