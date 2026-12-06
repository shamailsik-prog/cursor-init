import { describe, expect, it } from "vitest"
import { FieldValue } from "firebase-admin/firestore"
import { adminDb } from "../src/admin"
import { EMULATORS, mintIdToken, uniq } from "./emu"
import { apiErrorOf, expectKind, viaApi } from "./api"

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
for (const name of PROVIDER_KEYS) delete process.env[name]

/**
 * L1-10. openMatter must refuse a listed member whose clearance is below the matter.
 * U02 and U05 are the refusals. U03 is the equal-clearance seat that stays allowed.
 */

type Matter = { matterId: string }
type Check = { checkId: string; result: string; decision: string }

const registerClient = viaApi<{ clientId: string }>("registerClient")
const runCheck = viaApi<Check>("runConflictCheck")
const openMatter = viaApi<Matter>("openMatter")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })

let mobileSeq = 0
const nextMobile = () => `0302${String(4000000 + ++mobileSeq)}`

async function setup() {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", clientPrefix: "SKD", matterPrefix: "NHS" })
  const partner = await mintIdToken(claims(firmId, "partner"))
  const client = await registerClient({
    token: partner.token,
    data: { firmId, name: "Tariq Zarvani", type: "individual", primaryMobile: nextMobile(), classification: "internal" },
  } as never)
  const check = await runCheck({
    token: partner.token,
    data: { firmId, client: { clientId: client.clientId }, opposingParties: [{ name: "Haris Qalbani" }] },
  } as never)
  expect(check).toMatchObject({ result: "CLEAR", decision: "cleared" })
  return { firmId, partner, checkId: check.checkId }
}

const open = (token: string, firmId: string, conflictCheckId: string, extra: Record<string, unknown>) =>
  openMatter({ token, data: { firmId, conflictCheckId, title: "Recovery suit", ...extra } } as never)

describe.skipIf(!EMULATORS)("openMatter member clearance (L1-10)", () => {
  it("U02 refuses an under-cleared member with assignee_clearance and writes nothing", async () => {
    const { firmId, partner, checkId } = await setup()
    const associate = await mintIdToken(claims(firmId, "associate", "internal"))
    const err = await apiErrorOf(open(partner.token, firmId, checkId, { classification: "confidential", memberUserIds: [associate.uid] }))
    expectKind(err, "permission-denied", "assignee_clearance")
    const check = (await adminDb().collection("conflict_checks").doc(checkId).get()).data()
    expect(check?.boundMatterId ?? null).toBeNull()
    const opened = await adminDb().collection("matters").where("conflictCheckId", "==", checkId).get()
    expect(opened.size).toBe(0)
  })

  it("U03 seats a member whose clearance equals the matter label", async () => {
    const { firmId, partner, checkId } = await setup()
    const associate = await mintIdToken(claims(firmId, "associate", "internal"))
    const out = await open(partner.token, firmId, checkId, { classification: "internal", memberUserIds: [associate.uid] })
    const member = (await adminDb().collection("matter_members").doc(`${out.matterId}_${associate.uid}`).get()).data()
    expect(member).toMatchObject({ userId: associate.uid, classification: "internal", firmId })
  })

  it("U05 refuses a staff member whose stored clearance is missing", async () => {
    const { firmId, partner, checkId } = await setup()
    const associate = await mintIdToken(claims(firmId, "associate", "privileged-restricted"))
    await adminDb().collection("users").doc(associate.uid).update({ clearanceLevel: FieldValue.delete() })
    const err = await apiErrorOf(open(partner.token, firmId, checkId, { classification: "internal", memberUserIds: [associate.uid] }))
    expectKind(err, "permission-denied", "assignee_clearance")
    const opened = await adminDb().collection("matters").where("conflictCheckId", "==", checkId).get()
    expect(opened.size).toBe(0)
  })

  it("U05 refuses an inactive assignee with invalid_member and writes nothing", async () => {
    const { firmId, partner, checkId } = await setup()
    const associate = await mintIdToken(claims(firmId, "associate", "internal"))
    await adminDb().collection("users").doc(associate.uid).update({ active: false })
    const err = await apiErrorOf(open(partner.token, firmId, checkId, { classification: "internal", memberUserIds: [associate.uid] }))
    expectKind(err, "invalid-argument", "invalid_member")
    const opened = await adminDb().collection("matters").where("conflictCheckId", "==", checkId).get()
    expect(opened.size).toBe(0)
  })
})
