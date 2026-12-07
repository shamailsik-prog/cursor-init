/**
 * Emulator proof for the restricted-row label stamp. Each test uses its own
 * project id on the emulator, so the operator script's full scan cannot see
 * another suite's rows. Refusal cases use a child process with no credentials.
 */
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { deleteApp, initializeApp, type App } from "firebase-admin/app"
import { getFirestore, type Firestore } from "firebase-admin/firestore"
import { assessRestrictedLabelMarker } from "../scripts/lib/restrictedRowLabelBackfillTarget"
import { HAS_AUTH_FIRESTORE_EMULATORS } from "./helpers/emulator-require"

process.env.METADATA_SERVER_DETECTION = "none"

const ROOT = path.resolve(__dirname, "..")

function cli(args: string[], env: NodeJS.ProcessEnv) {
  return spawnScript("scripts/backfill-restricted-row-labels.ts", args, env)
}

function convertCli(args: string[], env: NodeJS.ProcessEnv) {
  return spawnScript("scripts/backfill-convert-document-copies.ts", args, env)
}

function spawnScript(script: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  })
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

  it("stamps a legacy client and job, and only counts an unlabeled version", async () => {
    const { projectId, db } = isolated()
    await db.collection("entities").doc("e-1").set({ firmId: "firm-a", classification: "internal" })
    await db.collection("clients").doc("c-1").set({ firmId: "firm-a", entityId: "e-1" })
    await db.collection("matters").doc("m-job").set({ firmId: "firm-a", classification: "privileged", clientId: "c-1" })
    await db.collection("documents").doc("d-1").set({ firmId: "firm-a", matterId: "m-job", classification: "internal" })
    await db.collection("jobs").doc("j-legacy").set({ firmId: "firm-a", documentId: "d-1", classification: "internal" })
    await db.collection("document_versions").doc("v-ok").set({ firmId: "firm-a", documentId: "d-1", classification: "privileged" })
    await db.collection("document_versions").doc("v-open").set({ firmId: "firm-a", documentId: "d-1" })
    await db.collection("committee_outputs").doc("co-ok").set({ firmId: "firm-a", matterId: "m-job", classification: "internal" })

    const dry = cli(["--project", projectId], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(dry.status, dry.text).toBe(1)
    expect(dry.text).toContain("summary")
    expect(dry.text).toContain("unlabeled clients=1")
    expect(dry.text).toContain("unlabeled jobs=0")
    expect(dry.text).toContain("unlabeled document_versions=1 labeled=1")
    expect(dry.text).toContain("unlabeled committee_outputs=0 labeled=1")
    expect(dry.text).toContain("setMatterId=m-job")
    expect((await db.collection("clients").doc("c-1").get()).data()?.classification).toBeUndefined()
    expect((await db.collection("jobs").doc("j-legacy").get()).data()?.matterId).toBeUndefined()

    const applied = cli(["--project", projectId, "--apply"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(applied.status, applied.text).toBe(1)
    expect(applied.text).toContain("summary")
    expect((await db.collection("clients").doc("c-1").get()).data()?.classification).toBe("privileged")
    expect((await db.collection("jobs").doc("j-legacy").get()).data()).toMatchObject({
      classification: "privileged",
      matterId: "m-job",
    })
    expect((await db.collection("document_versions").doc("v-open").get()).data()?.classification).toBeUndefined()

    const again = cli(["--project", projectId, "--apply"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(again.status, again.text).toBe(1)
    expect(again.text).toContain("written=0")
    expect(again.text).toContain("summary stamps=0 alreadyLabeled=2 skipped=0 unlabeled=1 written=0")
  }, 40_000)

  it("convert backfill writes a stale workflow matterId and a second dry-run reports 0", async () => {
    const { projectId, db } = isolated()
    await db.collection("documents").doc("d-bound").set({ firmId: "firm-a", matterId: "m-1", classification: "internal" })
    await db.collection("documents").doc("d-loose").set({ firmId: "firm-a", matterId: null, classification: "confidential" })
    await db.collection("document_workflow").doc("d-bound").set({ firmId: "firm-a", documentId: "d-bound", matterId: null })
    await db.collection("document_workflow").doc("d-loose").set({ firmId: "firm-a", documentId: "d-loose", matterId: null })
    await db.collection("document_versions").doc("v-stale").set({
      firmId: "firm-a",
      documentId: "d-bound",
      matterId: null,
      classification: "internal",
    })

    const dry = convertCli(["--project", projectId], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(dry.status, dry.text).toBe(0)
    expect(dry.text).toContain("dry-run pending=2")
    expect(dry.text).toContain("summary pending=2")
    expect((await db.collection("document_workflow").doc("d-bound").get()).data()?.matterId).toBeNull()

    const applied = convertCli(["--project", projectId, "--apply"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(applied.status, applied.text).toBe(0)
    expect((await db.collection("document_workflow").doc("d-bound").get()).data()?.matterId).toBe("m-1")
    expect((await db.collection("document_versions").doc("v-stale").get()).data()?.matterId).toBe("m-1")
    expect((await db.collection("document_workflow").doc("d-loose").get()).data()?.matterId).toBeNull()

    const again = convertCli(["--project", projectId, "--expect-zero"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(again.status, again.text).not.toBe(0)
    expect(again.text).toContain("summary pending=0")
    expect(again.text).toContain("blocked=0")
    expect(again.text).toMatch(/left=[1-9]/)
  }, 40_000)

  it("A8 re-runs the dry-run and refuses six unlabeled rows that landed after the marker", async () => {
    const { projectId, db } = isolated()
    await db.collection("matters").doc("m-priv").set({ firmId: "firm-a", classification: "privileged" })
    const marker = path.join(mkdtempSync(path.join(tmpdir(), "rlabel-a8-")), "marker.json")
    const clean = cli(["--project", projectId, "--marker", marker], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(clean.status, clean.text).toBe(0)
    const produced = JSON.parse(readFileSync(marker, "utf8")) as { mode: string; projectId: string }
    produced.mode = "project"
    produced.projectId = projectId
    writeFileSync(marker, JSON.stringify(produced))
    const checker = spawnScript("scripts/check-restricted-label-marker.ts", ["--project", projectId, "--marker", marker], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(checker.status, checker.text).not.toBe(0)
    expect(checker.text).toContain("marker refused: emulator")
    expect(checker.text).not.toContain("re-dry-run is 0")
    for (let index = 0; index < 6; index += 1) {
      await db.collection("matter_members").doc(`new-${index}`).set({ firmId: "firm-a", matterId: "m-priv" })
    }
    const again = spawnScript("scripts/check-restricted-label-marker.ts", ["--project", projectId, "--marker", marker], childEnv(undefined))
    expect(again.status, again.text).not.toBe(0)
    expect(again.text).toContain("marker refused: credential")
    expect(again.text).not.toContain("re-dry-run is 0")
    expect(again.text).not.toContain("marker refused: live")
  }, 40_000)

  it("repair-observed writes a label from the document and matter and leaves a row with no source", async () => {
    const { projectId, db } = isolated()
    await db.collection("matters").doc("m-priv").set({ firmId: "firm-a", classification: "privileged" })
    await db.collection("documents").doc("d-1").set({ firmId: "firm-a", matterId: "m-priv", classification: "internal" })
    await db.collection("document_versions").doc("v-open").set({ firmId: "firm-a", documentId: "d-1" })
    await db.collection("document_versions").doc("v-orphan").set({ firmId: "firm-a" })
    await db.collection("committee_outputs").doc("co-open").set({ firmId: "firm-a", matterId: "m-priv" })
    const dry = cli(["--project", projectId, "--repair-observed"], childEnv(process.env.FIRESTORE_EMULATOR_HOST))
    expect(dry.status, dry.text).toBe(1)
    expect(dry.text).toContain("repair document_versions/v-open classification=privileged")
    expect((await db.collection("document_versions").doc("v-open").get()).data()?.classification).toBeUndefined()
    const applied = cli(
      ["--project", projectId, "--repair-observed", "--apply"],
      childEnv(process.env.FIRESTORE_EMULATOR_HOST)
    )
    expect(applied.status, applied.text).toBe(1)
    expect((await db.collection("document_versions").doc("v-open").get()).data()?.classification).toBe("privileged")
    expect((await db.collection("committee_outputs").doc("co-open").get()).data()?.classification).toBe("privileged")
    expect((await db.collection("document_versions").doc("v-orphan").get()).data()?.classification).toBeUndefined()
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
