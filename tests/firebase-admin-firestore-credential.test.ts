/**
 * Admin Firestore uses the same credential precedence as session resolution.
 * The private key is generated in the test process.
 */
import { generateKeyPairSync } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const admin = vi.hoisted(() => ({
  apps: [] as unknown[],
  initializeApp: vi.fn((opts: unknown) => ({ name: "app", opts })),
  applicationDefault: vi.fn(() => ({ kind: "adc" })),
  cert: vi.fn((fields: unknown) => ({ kind: "cert", fields })),
  getFirestore: vi.fn(() => ({ kind: "db" })),
}))
vi.mock("firebase-admin/app", () => ({
  getApps: () => admin.apps,
  initializeApp: admin.initializeApp,
  applicationDefault: admin.applicationDefault,
  cert: admin.cert,
}))
vi.mock("firebase-admin/firestore", () => ({ getFirestore: admin.getFirestore }))

import { PersistenceConfigurationError } from "@/platform/persistence/errors"
import {
  firestorePersistenceConfigured,
  getProductionFirestore,
  resetProductionFirestoreForTests,
} from "@/platform/persistence/adminFirestore"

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

function serviceAccountJson(privateKey: string, projectId = "proj-json"): string {
  return JSON.stringify({
    type: "service_account",
    project_id: projectId,
    client_email: "runtime@proj-json.iam.gserviceaccount.com",
    private_key: privateKey,
  })
}

beforeEach(() => {
  resetProductionFirestoreForTests()
  admin.apps = []
  admin.initializeApp.mockClear()
  admin.applicationDefault.mockClear()
  admin.cert.mockClear()
  vi.stubEnv("NODE_ENV", "test")
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", "")
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "")
  vi.stubEnv("FIREBASE_PROJECT_ID", "")
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
  vi.stubEnv("GCLOUD_PROJECT", "")
  vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  resetProductionFirestoreForTests()
})

describe("getProductionFirestore credential precedence", () => {
  it("treats a non-blank JSON variable as configured outside production", () => {
    expect(firestorePersistenceConfigured({ NODE_ENV: "test", FIREBASE_SERVICE_ACCOUNT_JSON: "{}" } as NodeJS.ProcessEnv)).toBe(true)
  })

  it("uses cert() from FIREBASE_SERVICE_ACCOUNT_JSON ahead of a key-file path", async () => {
    const pem = rsaPem()
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", serviceAccountJson(pem))
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
    await getProductionFirestore()
    expect(admin.cert).toHaveBeenCalledWith({
      projectId: "proj-json",
      clientEmail: "runtime@proj-json.iam.gserviceaccount.com",
      privateKey: pem,
    })
    expect(admin.applicationDefault).not.toHaveBeenCalled()
    expect(admin.initializeApp).toHaveBeenCalledWith({
      credential: { kind: "cert", fields: admin.cert.mock.calls[0][0] },
      projectId: "proj-json",
    })
  })

  it("uses application default when only the key-file path is set", async () => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
    vi.stubEnv("FIREBASE_PROJECT_ID", "demo-p")
    await getProductionFirestore()
    expect(admin.cert).not.toHaveBeenCalled()
    expect(admin.initializeApp).toHaveBeenCalledWith({
      credential: { kind: "adc" },
      projectId: "demo-p",
    })
  })

  it("uses application default on a hosted runtime when neither JSON nor a path is set", async () => {
    vi.stubEnv("NODE_ENV", "production")
    await getProductionFirestore()
    expect(admin.cert).not.toHaveBeenCalled()
    expect(admin.applicationDefault).toHaveBeenCalledTimes(1)
    expect(admin.initializeApp).toHaveBeenCalledWith({ credential: { kind: "adc" } })
  })

  it("fails closed when the JSON is malformed and does not echo it", async () => {
    const raw = `{"project_id":"p","client_email":"a@b.c","private_key":"${MARKER}"}`
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", raw)
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
    const logs: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    })
    const err = await getProductionFirestore().then(
      () => null,
      (caught: unknown) => caught
    )
    spy.mockRestore()
    expect(err).toBeInstanceOf(PersistenceConfigurationError)
    const message = (err as Error).message
    expect(message).not.toContain(MARKER)
    expect(message).not.toContain(raw)
    expect(message.includes("FIREBASE_")).toBe(false)
    expect(logs.join("\n")).not.toContain(MARKER)
    expect(admin.initializeApp).not.toHaveBeenCalled()
    expect(admin.applicationDefault).not.toHaveBeenCalled()
    expect(admin.cert).not.toHaveBeenCalled()
  })

  it("does not pass a credential to the emulator, and still refuses a malformed JSON value", async () => {
    const pem = rsaPem()
    vi.stubEnv("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080")
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", serviceAccountJson(pem))
    vi.stubEnv("FIREBASE_PROJECT_ID", "proj-json")
    await getProductionFirestore()
    expect(admin.cert).not.toHaveBeenCalled()
    expect(admin.applicationDefault).not.toHaveBeenCalled()
    expect(admin.initializeApp).toHaveBeenCalledWith({ projectId: "proj-json" })

    resetProductionFirestoreForTests()
    admin.initializeApp.mockClear()
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", MARKER)
    await expect(getProductionFirestore()).rejects.toBeInstanceOf(PersistenceConfigurationError)
    expect(admin.initializeApp).not.toHaveBeenCalled()
  })

  it.each(["FIREBASE_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"])(
    "refuses a %s that differs from the JSON project id",
    async (name) => {
      const pem = rsaPem()
      vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", serviceAccountJson(pem))
      vi.stubEnv("FIREBASE_PROJECT_ID", "")
      vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
      vi.stubEnv("GCLOUD_PROJECT", "")
      vi.stubEnv(name, "env-project")
      vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
      const err = await getProductionFirestore().then(
        () => null,
        (caught: unknown) => caught
      )
      expect(err).toBeInstanceOf(PersistenceConfigurationError)
      expect((err as Error).message).toBe(
        "SIKANDER_PERSISTENCE_MODE=firestore but the Admin credential could not be loaded."
      )
      expect((err as Error).message.includes(name)).toBe(false)
      expect((err as Error).message.includes("env-project")).toBe(false)
      expect(admin.initializeApp).not.toHaveBeenCalled()
      expect(admin.cert).not.toHaveBeenCalled()
      expect(admin.applicationDefault).not.toHaveBeenCalled()
    }
  )

  it.each([
    ["proj", "proj-stg"],
    ["proj-stg", "proj"],
    ["Proj-Stg", "proj-stg"],
  ])(
    "refuses FIREBASE_PROJECT_ID %s against JSON %s when NODE_ENV is production",
    async (envProject, jsonProject) => {
      const pem = rsaPem()
      vi.stubEnv("NODE_ENV", "production")
      vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", serviceAccountJson(pem, jsonProject))
      vi.stubEnv("FIREBASE_PROJECT_ID", envProject)
      vi.stubEnv("GOOGLE_CLOUD_PROJECT", "")
      vi.stubEnv("GCLOUD_PROJECT", "")
      vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
      const err = await getProductionFirestore().then(
        () => null,
        (caught: unknown) => caught
      )
      expect(err).toBeInstanceOf(PersistenceConfigurationError)
      expect((err as Error).message).toBe(
        "SIKANDER_PERSISTENCE_MODE=firestore but the Admin credential could not be loaded."
      )
      expect((err as Error).message.includes(envProject)).toBe(false)
      expect((err as Error).message.includes(jsonProject)).toBe(false)
      expect(admin.initializeApp).not.toHaveBeenCalled()
      expect(admin.cert).not.toHaveBeenCalled()
      expect(admin.applicationDefault).not.toHaveBeenCalled()
    }
  )

  it("accepts projectId as well as project_id, and retries after a failed load", async () => {
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", " ")
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/k.json")
    await expect(getProductionFirestore()).rejects.toBeInstanceOf(PersistenceConfigurationError)
    expect(admin.applicationDefault).not.toHaveBeenCalled()

    const pem = rsaPem()
    vi.stubEnv(
      "FIREBASE_SERVICE_ACCOUNT_JSON",
      JSON.stringify({
        type: "service_account",
        projectId: "proj-camel",
        clientEmail: "runtime@proj-camel.iam.gserviceaccount.com",
        privateKey: pem,
      })
    )
    vi.stubEnv("FIREBASE_PROJECT_ID", "proj-camel")
    await getProductionFirestore()
    expect(admin.cert).toHaveBeenCalledWith({
      projectId: "proj-camel",
      clientEmail: "runtime@proj-camel.iam.gserviceaccount.com",
      privateKey: pem,
    })
    expect(admin.initializeApp).toHaveBeenCalledWith({
      credential: { kind: "cert", fields: admin.cert.mock.calls[0][0] },
      projectId: "proj-camel",
    })
    expect(admin.applicationDefault).not.toHaveBeenCalled()
  })
})
