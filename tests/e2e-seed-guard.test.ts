/**
 * Scripts that create test users or privileged data must refuse, and exit
 * non-zero, before any write unless the process is on a loopback emulator,
 * a demo- or test project id, and no service-account credential.
 */
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  requireE2eSeedTarget,
  seedTargetRefusal,
} from "../scripts/lib/e2eSeedGuard.mjs"

const REPO = new URL("..", import.meta.url)

const allowed = {
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:19099",
  GCLOUD_PROJECT: "demo-sikander",
  FIREBASE_PROJECT_ID: "demo-sikander",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-sikander",
  GOOGLE_CLOUD_PROJECT: "demo-sikander",
  FIREBASE_CONFIG: JSON.stringify({
    projectId: "demo-sikander",
    storageBucket: "demo-sikander.appspot.com",
    databaseURL: "https://demo-sikander.firebaseio.com",
  }),
}

function refusal(extra: Record<string, string | undefined>): string | null {
  return seedTargetRefusal({ ...allowed, ...extra })
}

describe("seed target guard", () => {
  it("allows the loopback emulator on a demo project with no credential", () => {
    expect(seedTargetRefusal(allowed)).toBeNull()
    let exited = false
    expect(requireE2eSeedTarget(allowed, { exit: () => { exited = true } })).toBe("demo-sikander")
    expect(exited).toBe(false)
  })

  it("allows localhost and ::1, and a test project id", () => {
    expect(refusal({
      FIRESTORE_EMULATOR_HOST: "localhost:18088",
      FIREBASE_AUTH_EMULATOR_HOST: "[::1]:19099",
    })).toBeNull()
    expect(refusal({
      FIRESTORE_EMULATOR_HOST: "LOCALHOST",
      FIREBASE_AUTH_EMULATOR_HOST: "::1",
      GCLOUD_PROJECT: "test-sikander",
      FIREBASE_PROJECT_ID: "test-sikander",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "test-sikander",
      GOOGLE_CLOUD_PROJECT: "test-sikander",
      FIREBASE_CONFIG: JSON.stringify({ projectId: "test-sikander" }),
    })).toBeNull()
    expect(refusal({
      GCLOUD_PROJECT: "sikander-test",
      FIREBASE_PROJECT_ID: "sikander-test",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-test",
      GOOGLE_CLOUD_PROJECT: "sikander-test",
      FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-test" }),
    })).toBeNull()
  })

  it("allows the env the lawyer-journey job builds", () => {
    const journey = {
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:19099",
      GCLOUD_PROJECT: "demo-sikander",
      FIREBASE_PROJECT_ID: "demo-sikander",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-sikander",
      FIREBASE_CONFIG: JSON.stringify({
        projectId: "demo-sikander",
        storageBucket: "demo-sikander.appspot.com",
        databaseURL: "https://demo-sikander.firebaseio.com",
      }),
    }
    expect(seedTargetRefusal(journey)).toBeNull()
    expect(requireE2eSeedTarget(journey, { exit: () => { throw new Error("exit") } })).toBe("demo-sikander")
  })

  it("allows the demo default when no project id is set", () => {
    expect(seedTargetRefusal({
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088",
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:19099",
    })).toBeNull()
    expect(requireE2eSeedTarget({
      FIRESTORE_EMULATOR_HOST: " 127.0.0.1:18088 ",
      FIREBASE_AUTH_EMULATOR_HOST: "http://127.0.0.1:19099",
    }, { exit: () => { throw new Error("exit") } })).toBe("demo-sikander")
  })

  it("treats a blank credential variable as absent", () => {
    expect(refusal({
      GOOGLE_APPLICATION_CREDENTIALS: "   ",
      FIREBASE_SERVICE_ACCOUNT_JSON: "",
    })).toBeNull()
  })

  it("refuses when FIRESTORE_EMULATOR_HOST is unset", () => {
    expect(refusal({ FIRESTORE_EMULATOR_HOST: undefined })).toMatch(/FIRESTORE_EMULATOR_HOST/)
    expect(refusal({ FIRESTORE_EMULATOR_HOST: "   " })).toMatch(/FIRESTORE_EMULATOR_HOST/)
  })

  it("refuses when FIREBASE_AUTH_EMULATOR_HOST is unset", () => {
    expect(refusal({ FIREBASE_AUTH_EMULATOR_HOST: undefined })).toMatch(/FIREBASE_AUTH_EMULATOR_HOST/)
    expect(seedTargetRefusal({
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088",
    })).toMatch(/FIREBASE_AUTH_EMULATOR_HOST/)
  })

  it("refuses an emulator host that is not 127.0.0.1, localhost, or ::1", () => {
    for (const host of [
      "firestore.googleapis.com",
      "10.0.0.5:8080",
      "0.0.0.0:8080",
      "127.0.0.2:8080",
      "127.0.0.1.evil.com",
      "localhost.evil.com",
      "http://evil.com",
      "[::ffff:127.0.0.1]:8080",
      "127.0.0.1:8080/path",
      "user@127.0.0.1:8080",
      "127.0.0.1:0",
      "127.0.0.1:18088:80",
    ]) {
      expect(refusal({ FIRESTORE_EMULATOR_HOST: host }), host).toMatch(/FIRESTORE_EMULATOR_HOST/)
      expect(refusal({ FIREBASE_AUTH_EMULATOR_HOST: host }), host).toMatch(/FIREBASE_AUTH_EMULATOR_HOST/)
    }
  })

  it("refuses a production project id", () => {
    const reason = refusal({
      GCLOUD_PROJECT: "sikander-legal-os-prod",
      FIREBASE_PROJECT_ID: "sikander-legal-os-prod",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-prod",
      GOOGLE_CLOUD_PROJECT: "sikander-legal-os-prod",
      FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-legal-os-prod" }),
    })
    expect(reason).toMatch(/project id/)
    expect(reason).not.toContain("sikander-legal-os-prod")
  })

  it("refuses a staging project id", () => {
    expect(refusal({
      GCLOUD_PROJECT: "sikander-legal-os-stg",
      FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-stg",
      GOOGLE_CLOUD_PROJECT: "sikander-legal-os-stg",
      FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-legal-os-stg" }),
    })).toMatch(/project id/)
  })

  it("refuses an empty project id", () => {
    expect(refusal({ GCLOUD_PROJECT: "" })).toMatch(/project id/)
    expect(refusal({ GCLOUD_PROJECT: "   " })).toMatch(/project id/)
    expect(refusal({ GCLOUD_PROJECT: "Demo-Sikander" })).toMatch(/project id/)
    expect(refusal({ GCLOUD_PROJECT: "contest-prod" })).toMatch(/project id/)
  })

  it("refuses when a project id variable names a different project", () => {
    expect(refusal({ FIREBASE_PROJECT_ID: "demo-other" })).toMatch(/disagree|project id/)
    expect(refusal({
      FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-legal-os-prod" }),
    })).toMatch(/project id/)
    expect(refusal({ FIREBASE_CONFIG: "not-json" })).toMatch(/FIREBASE_CONFIG/)
    expect(refusal({ FIREBASE_CONFIG: "not-json" })).not.toContain("not-json")
  })

  it("refuses when GOOGLE_APPLICATION_CREDENTIALS is set, even on the emulator", () => {
    const secret = "SENTINEL_KEY_PATH"
    const reason = refusal({ GOOGLE_APPLICATION_CREDENTIALS: `/tmp/${secret}.json` })
    expect(reason).toMatch(/GOOGLE_APPLICATION_CREDENTIALS/)
    expect(reason).not.toContain(secret)
  })

  it("refuses a service-account credential without echoing it", () => {
    const secret = "SENTINEL-KEY-MATERIAL"
    const json = `{"type":"service_account","token":"${secret}"}`
    const named = refusal({ FIREBASE_SERVICE_ACCOUNT_JSON: json })
    expect(named).toMatch(/service-account/)
    expect(named).not.toContain(secret)
    const hidden = refusal({ UNRELATED_CONFIG: json })
    expect(hidden).toMatch(/service-account/)
    expect(hidden).not.toContain(secret)
    const base64 = refusal({ FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(json).toString("base64") })
    expect(base64).toMatch(/service-account/)
    expect(base64).not.toContain(secret)
  })

  it("exits 1 and writes the refusal before returning a project id", () => {
    const lines: string[] = []
    let code = 0
    expect(() => requireE2eSeedTarget(
      { ...allowed, GCLOUD_PROJECT: "sikander-legal-os-prod", FIREBASE_PROJECT_ID: "sikander-legal-os-prod", GOOGLE_CLOUD_PROJECT: "sikander-legal-os-prod", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "sikander-legal-os-prod", FIREBASE_CONFIG: JSON.stringify({ projectId: "sikander-legal-os-prod" }) },
      {
        exit: (status: number) => { code = status },
        write: (line: string) => { lines.push(line) },
      },
    )).toThrow(/refuses/)
    expect(code).toBe(1)
    expect(lines.join("")).toMatch(/refuses/)
    expect(lines.join("")).not.toContain("sikander-legal-os-prod")
  })
})

describe("seed scripts call the guard before any write", () => {
  const root = join(REPO.pathname, "scripts")

  function filesUnder(dir: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...filesUnder(path))
      else if (/\.(mjs|cjs|js|ts)$/.test(entry.name)) out.push(path)
    }
    return out
  }

  const creators = filesUnder(root).filter((path) => {
    if (path.endsWith(`${join("lib", "e2eSeedGuard.mjs")}`)) return false
    const src = readFileSync(path, "utf8")
    return /createUser\s*\(|setCustomUserClaims\s*\(|privileged-restricted/.test(src)
  })

  it("finds the seed scripts", () => {
    const names = creators.map((path) => path.slice(root.length + 1)).sort()
    expect(names).toEqual([
      "seed-e2e-console-user.mjs",
      "seed-e2e-court-presence.mjs",
      "seed-e2e-lawyer-journey.mjs",
      "seed-e2e-ops-matter.mjs",
    ])
  })

  it("calls requireE2eSeedTarget before initializeApp and createUser", () => {
    expect(creators.length).toBeGreaterThan(0)
    for (const path of creators) {
      const src = readFileSync(path, "utf8")
      const guard = src.indexOf("requireE2eSeedTarget(")
      const init = src.indexOf("initializeApp(")
      const create = src.indexOf("createUser(")
      expect(guard, path).toBeGreaterThan(-1)
      expect(init, path).toBeGreaterThan(guard)
      expect(create, path).toBeGreaterThan(guard)
    }
  })

  it("each seed script exits non-zero before a write when the project is production", () => {
    for (const path of creators) {
      const result = spawnSync(process.execPath, [path], {
        cwd: REPO,
        env: {
          FIRESTORE_EMULATOR_HOST: "127.0.0.1:18088",
          FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:19099",
          GCLOUD_PROJECT: "sikander-legal-os-prod",
          FIREBASE_PROJECT_ID: "sikander-legal-os-prod",
          GOOGLE_CLOUD_PROJECT: "sikander-legal-os-prod",
        },
        encoding: "utf8",
        timeout: 15000,
      })
      expect(result.status, `${path}\n${result.stderr}`).toBe(1)
      expect(result.stderr, path).toMatch(/refuses/)
      expect(result.stderr, path).not.toMatch(/ECONNREFUSED|projects\/sikander-legal-os-prod/)
      expect(result.stdout, path).toBe("")
    }
  })
})
