import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { CLAUSE_TYPES, CONTRACT_TYPES, SYNTHETIC_SAMPLE_BANNER } from "../src/d4/contractMaker/clauseLibrary"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

type ContractRead = {
  contractId: string
  matterId: string
  contractTypeId: string
  title: string
  classification: string
  currentVersion: number
  currentBodySha256: string
  assembledBody: string
  clauses: Array<{ clauseTypeId: string; provenanceKind: string; templateId: string | null; body: string }>
  variables: Record<string, string>
}

type TemplateView = {
  templateId: string
  name: string
  clauseTypeId: string | null
  currentVersion: number
  approved: boolean
}

type TemplateRead = TemplateView & { body: string; version: number; sourceKind: string }

const createContractApi = viaApi<ContractRead>("createContract")
const listTypesApi = viaApi<{ contractTypes: Array<{ id: string }>; clauseTypes: Array<{ id: string }> }>("listContractTypes")
const insertClauseApi = viaApi<ContractRead>("insertClause")
const exportApi = viaApi<{ filename: string; mediaType: string; bytesBase64: string; format: string }>("exportContract")
const getContractApi = viaApi<ContractRead>("getContract")
const listContractsApi = viaApi<{ items: Array<{ contractId: string }>; nextCursor: string | null }>("listContracts")
const createTemplateApi = viaApi<TemplateView>("createTemplate")
const updateTemplateApi = viaApi<{ saved: boolean; template: TemplateView }>("updateTemplate")
const approveTemplateApi = viaApi<{ saved: boolean; template: TemplateView }>("approveTemplate")
const deleteTemplateApi = viaApi<{ deleted: boolean; templateId: string }>("deleteTemplate")
const listTemplatesApi = viaApi<{ items: TemplateView[] }>("listTemplates")
const getTemplateApi = viaApi<TemplateRead>("getTemplate")
const applyTemplateApi = viaApi<ContractRead>("applyTemplate")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })

type Member = { uid: string; token: string }
type Firm = { firmId: string; matterId: string; P: Member; intern: Member; outsider: Member }

async function addMember(firmId: string, matterId: string, uid: string): Promise<void> {
  await adminDb().collection("matter_members").doc(`${matterId}_${uid}`).set({ firmId, matterId, userId: uid, classification: "internal" })
}

async function newFirm(): Promise<Firm> {
  const firmId = uniq("firm")
  await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal", rateLimits: { general: 1000 } })
  const matterId = uniq("matter")
  await adminDb()
    .collection("matters")
    .doc(matterId)
    .set({ firmId, classification: "internal", title: "Corporate matter", stage: "pre_filing", status: "open", createdAt: Timestamp.now() })
  const mint = async (role: string, member = true): Promise<Member> => {
    const m = await mintIdToken(claims(firmId, role))
    if (member) await addMember(firmId, matterId, m.uid)
    return m
  }
  const [P, intern, outsider] = [await mint("partner"), await mint("intern"), await mint("partner", false)]
  return { firmId, matterId, P, intern, outsider }
}

const send = <T>(api: (c: never) => Promise<T>, f: Firm, m: Member, data: Record<string, unknown>): Promise<T> =>
  api({ token: m.token, data: { firmId: f.firmId, ...data } } as never)

const VARS = { partyA: "Alpha (Pvt) Ltd", partyB: "Beta Traders", effectiveDate: "1 January 2026", governingCity: "Karachi" }

function expectErr(err: ApiError, status: number, code: string): void {
  expect({ status: err.status, code: err.code }).toEqual({ status, code })
}

const byFirm = async (collection: string, firmId: string): Promise<Array<{ id: string; data: DocumentData }>> =>
  (await adminDb().collection(collection).where("firmId", "==", firmId).get()).docs.map((d) => ({ id: d.id, data: d.data() }))

describe.skipIf(!EMULATORS)("Module 25/30 contract maker and templates engine", () => {
  it("lists the clause and contract catalogues", async () => {
    const f = await newFirm()
    const listed = await send(listTypesApi, f, f.P, {})
    expect(listed.clauseTypes.map((c) => c.id)).toEqual(CLAUSE_TYPES.map((c) => c.id))
    expect(listed.contractTypes.map((c) => c.id)).toEqual(CONTRACT_TYPES.map((c) => c.id))
  })

  it("assembles an NDA from the labelled seed, stores a version, and exports DOCX and PDF", async () => {
    const f = await newFirm()
    const created = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Mutual NDA",
      variables: VARS,
    })
    expect(created.contractId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(created.currentVersion).toBe(1)
    expect(created.assembledBody).toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(created.assembledBody).toContain("Alpha (Pvt) Ltd")
    expect(created.assembledBody).toContain("[REQUIRES VERIFICATION]")
    expect(created.clauses.every((c) => c.provenanceKind === "synthetic_seed")).toBe(true)
    const stored = (await adminDb().collection("contracts").doc(created.contractId).get()).data()
    expect(stored).toMatchObject({ firmId: f.firmId, matterId: f.matterId, title: "Mutual NDA", currentVersion: 1 })
    expect(stored?.assembledBody).toBe(created.assembledBody)
    const v1 = (await adminDb().collection("contract_versions").doc(`${created.contractId}_1`).get()).data()
    expect(v1).toMatchObject({ firmId: f.firmId, contractId: created.contractId, version: 1 })

    const listed = await send(listContractsApi, f, f.P, { matterId: f.matterId })
    expect(listed.items.map((i) => i.contractId)).toContain(created.contractId)
    const got = await send(getContractApi, f, f.P, { contractId: created.contractId })
    expect(got.assembledBody).toBe(created.assembledBody)

    const docx = await send(exportApi, f, f.P, { contractId: created.contractId, format: "docx" })
    expect(docx.filename).toBe(`${created.contractId}.docx`)
    expect(Buffer.from(docx.bytesBase64, "base64").subarray(0, 2).toString()).toBe("PK")
    const pdf = await send(exportApi, f, f.P, { contractId: created.contractId, format: "pdf" })
    expect(Buffer.from(pdf.bytesBase64, "base64").toString("utf8").startsWith("%PDF-1.4")).toBe(true)
  })

  it("prefers a firm template over the seed and versions an insert", async () => {
    const f = await newFirm()
    const tmpl = await send(createTemplateApi, f, f.P, {
      name: "House parties",
      clauseTypeId: "parties",
      body: "FIRM STYLE. {{partyA}} and {{partyB}} of {{governingCity}} on {{effectiveDate}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "partyB", required: true, description: "B" },
        { name: "governingCity", required: true, description: "city" },
        { name: "effectiveDate", required: true, description: "date" },
      ],
    })
    expect(tmpl.currentVersion).toBe(1)
    expect(tmpl.approved).toBe(false)
    const loaded = await send(getTemplateApi, f, f.P, { templateId: tmpl.templateId })
    expect(loaded.sourceKind).toBe("firm_template")
    expect(loaded.body).toContain("FIRM STYLE")
    expect(loaded.body).toContain("[REQUIRES VERIFICATION]")
    const listed = await send(listTemplatesApi, f, f.P, {})
    expect(listed.items.map((i) => i.templateId)).toContain(tmpl.templateId)

    const pending = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Pending NDA",
      variables: VARS,
    })
    expect(pending.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("synthetic_seed")
    expect(pending.assembledBody).not.toContain("FIRM STYLE")

    const approved = await send(approveTemplateApi, f, f.P, { templateId: tmpl.templateId })
    expect(approved.saved).toBe(true)
    expect(approved.template.approved).toBe(true)

    const created = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Firm NDA",
      variables: VARS,
    })
    const parties = created.clauses.find((c) => c.clauseTypeId === "parties")
    expect(parties?.provenanceKind).toBe("firm_template")
    expect(parties?.templateId).toBe(tmpl.templateId)
    expect(created.assembledBody).toContain("FIRM STYLE")
    expect(created.assembledBody).toContain("[REQUIRES VERIFICATION]")
    expect(created.assembledBody).toContain("Alpha (Pvt) Ltd")

    const inserted = await send(insertClauseApi, f, f.P, {
      contractId: created.contractId,
      baseVersion: 1,
      clauseTypeId: "taxes",
    })
    expect(inserted.currentVersion).toBe(2)
    expect(inserted.clauses.some((c) => c.clauseTypeId === "taxes")).toBe(true)
    expectErr(
      await apiErrorOf(
        send(insertClauseApi, f, f.P, { contractId: created.contractId, baseVersion: 1, clauseTypeId: "anti_bribery" })
      ),
      409,
      "contract_changed"
    )

    const updated = await send(updateTemplateApi, f, f.P, {
      templateId: tmpl.templateId,
      baseVersion: 1,
      name: "House parties v2",
      body: "FIRM STYLE v2. {{partyA}}.",
      variables: [{ name: "partyA", required: true, description: "A" }],
    })
    expect(updated.saved).toBe(true)
    expect(updated.template.currentVersion).toBe(2)
    expect(updated.template.approved).toBe(false)
    expectErr(
      await apiErrorOf(send(applyTemplateApi, f, f.P, { contractId: created.contractId, templateId: tmpl.templateId, baseVersion: 2 })),
      404,
      "not_found"
    )
    await send(approveTemplateApi, f, f.P, { templateId: tmpl.templateId })

    const applied = await send(applyTemplateApi, f, f.P, {
      contractId: created.contractId,
      templateId: tmpl.templateId,
      baseVersion: 2,
    })
    expect(applied.currentVersion).toBe(3)
    const appliedParties = applied.clauses.find((c) => c.clauseTypeId === "parties")
    expect(appliedParties?.body).toContain("FIRM STYLE v2")
    expect(applied.assembledBody).toContain("FIRM STYLE v2")

    const schemaOnly = await send(updateTemplateApi, f, f.P, {
      templateId: tmpl.templateId,
      baseVersion: 2,
      name: "House parties v2",
      body: "FIRM STYLE v2. {{partyA}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "partyB", required: false, description: "B" },
      ],
    })
    expect(schemaOnly.saved).toBe(true)
    expect(schemaOnly.template.currentVersion).toBe(3)
    const noop = await send(updateTemplateApi, f, f.P, {
      templateId: tmpl.templateId,
      baseVersion: 3,
      name: "House parties v2",
      body: "FIRM STYLE v2. {{partyA}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "partyB", required: false, description: "B" },
      ],
    })
    expect(noop.saved).toBe(false)
    expect(noop.template.currentVersion).toBe(3)
  })

  it("does not auto-apply a privileged template onto an internal matter", async () => {
    const f = await newFirm()
    const tmpl = await send(createTemplateApi, f, f.P, {
      name: "Restricted parties",
      clauseTypeId: "parties",
      classification: "privileged",
      body: "RESTRICTED STYLE. {{partyA}} and {{partyB}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "partyB", required: true, description: "B" },
      ],
    })
    await send(approveTemplateApi, f, f.P, { templateId: tmpl.templateId })
    const created = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Internal NDA",
      variables: VARS,
    })
    expect(created.classification).toBe("internal")
    expect(created.assembledBody).not.toContain("RESTRICTED STYLE")
    expect(created.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("synthetic_seed")
  })

  it("refuses clerk and associate template writes with 403, and an unapproved governing-law clause is not auto-applied", async () => {
    const f = await newFirm()
    const clerk = await mintIdToken(claims(f.firmId, "clerk"))
    const associate = await mintIdToken(claims(f.firmId, "associate"))
    await addMember(f.firmId, f.matterId, clerk.uid)
    await addMember(f.firmId, f.matterId, associate.uid)
    const england = {
      name: "England governing law",
      clauseTypeId: "governing_law",
      body: "This Agreement is governed by the laws of England and Wales.",
      variables: [] as Array<{ name: string; required: boolean; description: string }>,
    }
    expectErr(await apiErrorOf(send(createTemplateApi, f, clerk, england)), 403, "role_not_permitted")
    expectErr(await apiErrorOf(send(createTemplateApi, f, associate, england)), 403, "role_not_permitted")
    expect(await byFirm("firm_templates", f.firmId)).toHaveLength(0)

    const tmpl = await send(createTemplateApi, f, f.P, england)
    expect(tmpl.approved).toBe(false)
    expectErr(await apiErrorOf(send(updateTemplateApi, f, clerk, { templateId: tmpl.templateId, baseVersion: 1, name: england.name, body: england.body, variables: [] })), 403, "role_not_permitted")
    expectErr(await apiErrorOf(send(approveTemplateApi, f, associate, { templateId: tmpl.templateId })), 403, "role_not_permitted")
    expectErr(await apiErrorOf(send(deleteTemplateApi, f, clerk, { templateId: tmpl.templateId })), 403, "role_not_permitted")

    const nda = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Audit NDA",
      variables: VARS,
    })
    expect(nda.assembledBody).not.toContain("laws of England and Wales")
    expect(nda.assembledBody).toContain("[REQUIRES VERIFICATION]")
    const deleted = await send(deleteTemplateApi, f, f.P, { templateId: tmpl.templateId })
    expect(deleted.deleted).toBe(true)
    expect(await byFirm("firm_templates", f.firmId)).toHaveLength(0)
  })

  it("rejects an undeclared template variable at save and falls back to the labelled seed at assemble", async () => {
    const f = await newFirm()
    expectErr(
      await apiErrorOf(
        send(createTemplateApi, f, f.P, {
          name: "Broken parties",
          clauseTypeId: "parties",
          body: "Hello {{partyBB}} and {{partyA}}.",
          variables: [{ name: "partyA", required: true, description: "A" }],
        })
      ),
      400,
      "undeclared_variable"
    )
    expect(await byFirm("firm_templates", f.firmId)).toHaveLength(0)

    const tmpl = await send(createTemplateApi, f, f.P, {
      name: "Poisoned later",
      clauseTypeId: "parties",
      body: "SAFE STYLE. {{partyA}}.",
      variables: [{ name: "partyA", required: true, description: "A" }],
    })
    await send(approveTemplateApi, f, f.P, { templateId: tmpl.templateId })
    await adminDb()
      .collection("firm_template_versions")
      .doc(`${tmpl.templateId}_1`)
      .update({ body: "POISON {{partyBB}}. {{partyA}}." })
    const created = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Fallback NDA",
      variables: VARS,
    })
    expect(created.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("synthetic_seed")
    expect(created.assembledBody).not.toContain("POISON")
    expect(created.assembledBody).toContain(SYNTHETIC_SAMPLE_BANNER)
  })

  it("refuses an intern and a non-member; stores nothing for them", async () => {
    const f = await newFirm()
    expectErr(await apiErrorOf(send(createContractApi, f, f.intern, { matterId: f.matterId, contractTypeId: "nda", title: "X", variables: VARS })), 403, "intern_channel_denied")
    expectErr(await apiErrorOf(send(createContractApi, f, f.outsider, { matterId: f.matterId, contractTypeId: "nda", title: "X", variables: VARS })), 403, "not_member")
    expect(await byFirm("contracts", f.firmId)).toHaveLength(0)
    expectErr(await apiErrorOf(send(createTemplateApi, f, f.intern, { name: "T", clauseTypeId: "parties", body: "x {{partyA}}.", variables: [] })), 403, "intern_channel_denied")
    expect(await byFirm("firm_templates", f.firmId)).toHaveLength(0)
  })

  it("does not leak another firm's contract id", async () => {
    const a = await newFirm()
    const b = await newFirm()
    const created = await send(createContractApi, a, a.P, { matterId: a.matterId, contractTypeId: "nda", title: "A NDA", variables: VARS })
    expectErr(await apiErrorOf(send(getContractApi, b, b.P, { contractId: created.contractId })), 404, "not_found")
    expectErr(await apiErrorOf(send(createContractApi, a, a.P, { matterId: b.matterId, contractTypeId: "nda", title: "Cross", variables: VARS })), 404, "not_found")
  })

  it("raises on insert/apply of a privileged template and 404s a low-clearance member on get, export and list", async () => {
    const f = await newFirm()
    const lowMint = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, lowMint.uid)
    const low = { uid: lowMint.uid, token: lowMint.token }
    const partiesVars = [
      { name: "partyA", required: true, description: "A" },
      { name: "partyB", required: true, description: "B" },
    ]
    const taxesVars = [{ name: "partyA", required: true, description: "A" }]

    const privilegedParties = await send(createTemplateApi, f, f.P, {
      name: "Privileged parties",
      clauseTypeId: "parties",
      classification: "privileged",
      body: "PRIVILEGED PARTIES. {{partyA}} and {{partyB}}.",
      variables: partiesVars,
    })
    await send(approveTemplateApi, f, f.P, { templateId: privilegedParties.templateId })
    const privilegedTaxes = await send(createTemplateApi, f, f.P, {
      name: "Privileged taxes",
      clauseTypeId: "taxes",
      classification: "privileged",
      body: "PRIVILEGED TAXES. {{partyA}}.",
      variables: taxesVars,
    })
    await send(approveTemplateApi, f, f.P, { templateId: privilegedTaxes.templateId })

    const applied = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Apply escalation NDA",
      variables: VARS,
    })
    expect(applied.classification).toBe("internal")
    const afterApply = await send(applyTemplateApi, f, f.P, {
      contractId: applied.contractId,
      templateId: privilegedParties.templateId,
      baseVersion: 1,
    })
    expect(afterApply.classification).toBe("privileged")
    expect(afterApply.assembledBody).toContain("PRIVILEGED PARTIES")
    expect(afterApply.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("firm_template")

    expectErr(await apiErrorOf(send(getContractApi, f, low, { contractId: applied.contractId })), 404, "not_found")
    expectErr(await apiErrorOf(send(exportApi, f, low, { contractId: applied.contractId, format: "pdf" })), 404, "not_found")
    expectErr(
      await apiErrorOf(send(insertClauseApi, f, low, { contractId: applied.contractId, baseVersion: 2, clauseTypeId: "taxes" })),
      404,
      "not_found"
    )
    expectErr(
      await apiErrorOf(
        send(applyTemplateApi, f, low, { contractId: applied.contractId, templateId: privilegedTaxes.templateId, baseVersion: 2 })
      ),
      404,
      "not_found"
    )
    const listedAfterApply = await send(listContractsApi, f, low, { matterId: f.matterId })
    expect(listedAfterApply.items.map((i) => i.contractId)).not.toContain(applied.contractId)
    const partnerStillSees = await send(getContractApi, f, f.P, { contractId: applied.contractId })
    expect(partnerStillSees.classification).toBe("privileged")

    const inserted = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Insert escalation NDA",
      variables: VARS,
    })
    expect(inserted.classification).toBe("internal")
    const afterInsert = await send(insertClauseApi, f, f.P, {
      contractId: inserted.contractId,
      baseVersion: 1,
      clauseTypeId: "taxes",
      templateId: privilegedTaxes.templateId,
    })
    expect(afterInsert.classification).toBe("privileged")
    expect(afterInsert.assembledBody).toContain("PRIVILEGED TAXES")
    expectErr(await apiErrorOf(send(getContractApi, f, low, { contractId: inserted.contractId })), 404, "not_found")
    expectErr(await apiErrorOf(send(exportApi, f, low, { contractId: inserted.contractId, format: "docx" })), 404, "not_found")
    expectErr(
      await apiErrorOf(
        send(applyTemplateApi, f, low, { contractId: inserted.contractId, templateId: privilegedParties.templateId, baseVersion: 2 })
      ),
      404,
      "not_found"
    )
    const listedAfterInsert = await send(listContractsApi, f, low, { matterId: f.matterId })
    expect(listedAfterInsert.items.map((i) => i.contractId)).not.toContain(inserted.contractId)
    expect(listedAfterInsert.items.map((i) => i.contractId)).not.toContain(applied.contractId)
  })

  it("assembles board and shareholder resolutions without agreement-form BETWEEN or party blocks", async () => {
    const f = await newFirm()
    for (const contractTypeId of ["board_resolution", "shareholder_resolution"]) {
      const created = await send(createContractApi, f, f.P, {
        matterId: f.matterId,
        contractTypeId,
        title: contractTypeId === "board_resolution" ? "Board resolution" : "Shareholder resolution",
        variables: VARS,
      })
      expect(created.assembledBody).not.toMatch(/\bBETWEEN\b/)
      expect(created.assembledBody).not.toMatch(/consideration/i)
      expect(created.assembledBody).not.toMatch(/First Party|Second Party/)
      expect(created.assembledBody).toContain("RESOLVED THAT")
      expect(created.assembledBody).toContain("[REQUIRES VERIFICATION]")
    }
  })
})
