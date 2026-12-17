import { Timestamp } from "firebase-admin/firestore"
import { describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { SYNTHETIC_SAMPLE_BANNER } from "../src/d4/contractMaker/clauseLibrary"
import { gapPlaceholder } from "../src/d4/corporateAgreements/catalogue"
import { ApiError, apiErrorOf, viaApi } from "./api"
import { EMULATORS, mintIdToken, uniq } from "./emu"

type BriefRead = {
  briefId: string
  matterId: string
  agreementTypeId: string
  gaps: Array<{ field: string; placeholder: string; severity: string }>
  contractId: string | null
}

type Assembled = {
  contractId: string
  briefId: string
  agreementTypeId: string
  assembledBody: string
  classification: string
  currentVersion: number
  gaps: Array<{ field: string; placeholder: string; severity?: string }>
  engine: string
  clauses: Array<{ clauseTypeId: string; provenanceKind: string; templateId: string | null; body: string }>
  schedules: Array<{ id: string; heading: string }>
}

type TemplateView = { templateId: string; currentVersion: number }

const listTypesApi = viaApi<{ agreementTypes: Array<{ id: string; contractTypeId: string }> }>("listAgreementTypes")
const captureApi = viaApi<BriefRead>("captureBrief")
const getBriefApi = viaApi<BriefRead>("getBrief")
const listBriefsApi = viaApi<{ items: Array<{ briefId: string }>; nextCursor: string | null }>("listBriefs")
const assembleApi = viaApi<Assembled>("assembleFromBrief")
const configureApi = viaApi<Assembled>("configureSchedulesAndWarranties")
const exportApi = viaApi<{ filename: string; bytesBase64: string; format: string }>("exportAgreement")
const insertClauseApi = viaApi<{ assembledBody: string; currentVersion: number }>("insertClause")
const applyTemplateApi = viaApi<{ assembledBody: string; currentVersion: number }>("applyTemplate")
const getContractApi = viaApi<{ contractId: string; assembledBody: string; classification: string }>("getContract")
const createContractApi = viaApi<{ assembledBody: string; contractId: string }>("createContract")
const createTemplateApi = viaApi<TemplateView>("createTemplate")
const updateTemplateApi = viaApi<{ saved: boolean; template: TemplateView }>("updateTemplate")
const approveTemplateApi = viaApi<{ saved: boolean; template: TemplateView }>("approveTemplate")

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

function expectErr(err: ApiError, status: number, code: string): void {
  expect({ status: err.status, code: err.code }).toEqual({ status, code })
}

describe.skipIf(!EMULATORS)("L12.1 / L13.3 corporate agreements engine", () => {
  it("lists the nine agreement types", async () => {
    const f = await newFirm()
    const listed = await send(listTypesApi, f, f.P, {})
    expect(listed.agreementTypes.map((t) => t.id).sort()).toEqual(
      ["distribution", "employment", "jv", "lease", "loan_facility", "nda", "services_msa", "sha", "spa"].sort()
    )
    expect(listed.agreementTypes.find((t) => t.id === "spa")?.contractTypeId).toBe("share_purchase_agreement")
  })

  it("captures a partial brief, lists gaps, assembles with placeholders, and exports DOCX", async () => {
    const f = await newFirm()
    const captured = await send(captureApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "spa",
      partyA: "Alpha (Pvt) Ltd",
    })
    expect(captured.briefId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(captured.gaps.map((g) => g.field)).toContain("partyB")
    expect(captured.gaps.find((g) => g.field === "partyB")?.placeholder).toBe(gapPlaceholder("partyB"))
    const listed = await send(listBriefsApi, f, f.P, { matterId: f.matterId })
    expect(listed.items.map((i) => i.briefId)).toContain(captured.briefId)
    const got = await send(getBriefApi, f, f.P, { briefId: captured.briefId })
    expect(got.briefId).toBe(captured.briefId)

    const assembled = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      briefId: captured.briefId,
      partyB: "Beta Traders",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
    })
    expect(assembled.engine).toBe("l12_1")
    expect(assembled.agreementTypeId).toBe("spa")
    expect(assembled.assembledBody).toContain(SYNTHETIC_SAMPLE_BANNER)
    expect(assembled.assembledBody).toContain("Alpha (Pvt) Ltd")
    expect(assembled.assembledBody).toContain(gapPlaceholder("consideration"))
    expect(assembled.assembledBody).toContain("This Agreement is governed by the laws of Pakistan [REQUIRES VERIFICATION]")
    expect(assembled.assembledBody).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")
    expect(assembled.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("synthetic_seed")
    expect(assembled.clauses.find((c) => c.clauseTypeId === "stamp_duty")?.provenanceKind).toBe("synthetic_seed")
    expect(assembled.schedules.some((s) => s.id === "shares")).toBe(true)
    expect(assembled.gaps.map((g) => g.field)).toEqual(expect.arrayContaining(["consideration", "warrantySet", "conditionsPrecedent"]))
    expect(assembled.gaps.find((g) => g.field === "consideration")?.placeholder).toBe(gapPlaceholder("consideration"))
    expect(assembled.gaps.find((g) => g.field === "consideration")?.severity).toBe("required")
    const stored = (await adminDb().collection("contracts").doc(assembled.contractId).get()).data()
    expect(stored).toMatchObject({ firmId: f.firmId, matterId: f.matterId, engine: "l12_1", briefId: assembled.briefId })

    const configured = await send(configureApi, f, f.P, {
      contractId: assembled.contractId,
      baseVersion: assembled.currentVersion,
      includeScheduleIds: ["warranty", "disclosure"],
      warrantySet: "title and capacity",
    })
    expect(configured.currentVersion).toBe(assembled.currentVersion + 1)
    expect(configured.schedules.map((s) => s.id).sort()).toEqual(["disclosure", "warranty"])
    expect(configured.assembledBody).toContain("SCHEDULES")
    expect(configured.assembledBody).toContain("title and capacity")
    expect(configured.assembledBody).not.toContain(gapPlaceholder("warrantySet"))

    const docx = await send(exportApi, f, f.P, { contractId: assembled.contractId, format: "docx" })
    expect(docx.filename).toBe(`${assembled.contractId}.docx`)
    expect(Buffer.from(docx.bytesBase64, "base64").subarray(0, 2).toString()).toBe("PK")
  })

  it("refuses another firm's matter, an intern, and a non-member; stores nothing for them", async () => {
    const f = await newFirm()
    const other = await newFirm()
    expectErr(
      await apiErrorOf(send(assembleApi, other, other.P, { matterId: f.matterId, agreementTypeId: "nda", partyA: "A", partyB: "B" })),
      404,
      "not_found"
    )
    expectErr(
      await apiErrorOf(send(captureApi, f, f.intern, { matterId: f.matterId, agreementTypeId: "nda" })),
      403,
      "intern_channel_denied"
    )
    expectErr(
      await apiErrorOf(send(assembleApi, f, f.intern, { matterId: f.matterId, agreementTypeId: "nda", partyA: "A", partyB: "B" })),
      403,
      "intern_channel_denied"
    )
    expectErr(
      await apiErrorOf(send(assembleApi, f, f.outsider, { matterId: f.matterId, agreementTypeId: "nda", partyA: "A", partyB: "B" })),
      403,
      "not_member"
    )
    const captured = await send(captureApi, f, f.P, { matterId: f.matterId, agreementTypeId: "nda", partyA: "A" })
    expectErr(await apiErrorOf(send(getBriefApi, f, f.intern, { briefId: captured.briefId })), 403, "intern_channel_denied")
    expectErr(await apiErrorOf(send(listBriefsApi, f, f.intern, { matterId: f.matterId })), 403, "intern_channel_denied")
    expectErr(await apiErrorOf(send(getBriefApi, f, f.outsider, { briefId: captured.briefId })), 403, "not_member")
    expectErr(await apiErrorOf(send(listBriefsApi, f, f.outsider, { matterId: f.matterId })), 403, "not_member")
    expectErr(await apiErrorOf(send(captureApi, f, f.P, { agreementTypeId: "nda" })), 400, "matter_required")
    expectErr(
      await apiErrorOf(send(captureApi, f, f.P, { matterId: f.matterId, agreementTypeId: "not_a_type" })),
      400,
      "invalid_agreement_type"
    )
    expectErr(
      await apiErrorOf(send(assembleApi, f, f.P, { matterId: f.matterId, agreementTypeId: "nda", classification: "secret" })),
      400,
      "invalid_classification"
    )
    const briefs = await adminDb().collection("agreement_briefs").where("firmId", "==", f.firmId).get()
    const contracts = await adminDb().collection("contracts").where("firmId", "==", f.firmId).get()
    expect(briefs.docs.map((d) => d.id)).toEqual([captured.briefId])
    expect(contracts.size).toBe(0)
  })

  it("refuses a brief from another matter, filters listBriefs, and binds the cursor", async () => {
    const f = await newFirm()
    const otherMatter = uniq("matter")
    await adminDb()
      .collection("matters")
      .doc(otherMatter)
      .set({ firmId: f.firmId, classification: "internal", title: "Other", stage: "pre_filing", status: "open", createdAt: Timestamp.now() })
    await addMember(f.firmId, otherMatter, f.P.uid)
    const onHome = await send(captureApi, f, f.P, { matterId: f.matterId, agreementTypeId: "nda", partyA: "Home Co" })
    await send(captureApi, f, f.P, { matterId: f.matterId, agreementTypeId: "sha", partyA: "Home Co 2" })
    const onOther = await send(captureApi, f, f.P, { matterId: otherMatter, agreementTypeId: "nda", partyA: "Other Co" })
    expectErr(
      await apiErrorOf(send(assembleApi, f, f.P, { matterId: otherMatter, briefId: onHome.briefId, partyB: "B" })),
      404,
      "not_found"
    )
    const homeList = await send(listBriefsApi, f, f.P, { matterId: f.matterId })
    expect(homeList.items.map((i) => i.briefId)).toContain(onHome.briefId)
    expect(homeList.items.map((i) => i.briefId)).not.toContain(onOther.briefId)
    const page = await send(listBriefsApi, f, f.P, { matterId: f.matterId, limit: "1" })
    expect(page.nextCursor).toBeTruthy()
    expectErr(
      await apiErrorOf(send(listBriefsApi, f, f.P, { matterId: otherMatter, cursor: page.nextCursor })),
      400,
      "invalid_cursor"
    )
    const cursorId = page.items[0]?.briefId
    expect(cursorId).toBeTruthy()
    await adminDb().collection("agreement_briefs").doc(cursorId!).delete()
    expectErr(
      await apiErrorOf(send(listBriefsApi, f, f.P, { matterId: f.matterId, cursor: page.nextCursor })),
      400,
      "invalid_cursor"
    )
  })

  it("blocks a closed matter, a below-matter label, and a low-clearance read", async () => {
    const f = await newFirm()
    const closedId = uniq("matter")
    await adminDb()
      .collection("matters")
      .doc(closedId)
      .set({ firmId: f.firmId, classification: "internal", title: "Closed", stage: "pre_filing", status: "closed", createdAt: Timestamp.now() })
    await addMember(f.firmId, closedId, f.P.uid)
    expectErr(
      await apiErrorOf(send(captureApi, f, f.P, { matterId: closedId, agreementTypeId: "nda" })),
      409,
      "matter_closed"
    )
    expectErr(
      await apiErrorOf(send(assembleApi, f, f.P, { matterId: closedId, agreementTypeId: "nda", partyA: "A", partyB: "B" })),
      409,
      "matter_closed"
    )
    const openThenClosed = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
    })
    await adminDb().collection("matters").doc(f.matterId).update({ status: "closed" })
    expectErr(
      await apiErrorOf(
        send(configureApi, f, f.P, {
          contractId: openThenClosed.contractId,
          baseVersion: openThenClosed.currentVersion,
          includeScheduleIds: [],
        })
      ),
      409,
      "matter_closed"
    )
    await adminDb().collection("matters").doc(f.matterId).update({ status: "open" })
    expectErr(
      await apiErrorOf(
        send(assembleApi, f, f.P, { matterId: f.matterId, agreementTypeId: "nda", partyA: "A", partyB: "B", classification: "public" })
      ),
      422,
      "classification_below_matter"
    )
    const raised = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
      classification: "confidential",
    })
    expect(raised.classification).toBe("confidential")
    const brief = await send(getBriefApi, f, f.P, { briefId: raised.briefId })
    expect(brief.contractId).toBe(raised.contractId)
    const storedBrief = (await adminDb().collection("agreement_briefs").doc(raised.briefId).get()).data()
    expect(storedBrief?.classification).toBe("confidential")

    const privileged = await send(captureApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      classification: "privileged",
    })
    const lowMint = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, lowMint.uid)
    const low = { uid: lowMint.uid, token: lowMint.token }
    expectErr(await apiErrorOf(send(getBriefApi, f, low, { briefId: privileged.briefId })), 404, "not_found")
    const listed = await send(listBriefsApi, f, low, { matterId: f.matterId })
    expect(listed.items.map((i) => i.briefId)).not.toContain(privileged.briefId)
  })

  it("keeps applied template T1 and brief terms on schedule save and insertClause", async () => {
    const f = await newFirm()
    const partiesVars = [
      { name: "partyA", required: true, description: "A" },
      { name: "partyB", required: true, description: "B" },
      { name: "governingCity", required: true, description: "city" },
      { name: "effectiveDate", required: true, description: "date" },
    ]
    const t1 = await send(createTemplateApi, f, f.P, {
      name: "House parties T1",
      clauseTypeId: "parties",
      body: "FIRM T1. {{partyA}} and {{partyB}} of {{governingCity}} on {{effectiveDate}}.",
      variables: partiesVars,
    })
    await send(approveTemplateApi, f, f.P, { templateId: t1.templateId })
    const assembled = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "spa",
      partyA: "Alpha (Pvt) Ltd",
      partyB: "Beta Traders",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
      consideration: "Rs 10",
      keyTerms: "Locked box at signing",
      governingLaw: "Laws of Sindh [REQUIRES VERIFICATION]",
      disputeForum: "Courts of Karachi",
    })
    const parties = assembled.clauses.find((c) => c.clauseTypeId === "parties")
    expect(parties?.templateId).toBe(t1.templateId)
    expect(parties?.provenanceKind).toBe("firm_template")
    expect(parties?.body).toContain("FIRM T1")
    expect(parties?.body).toContain("[REQUIRES VERIFICATION]")
    expect(assembled.assembledBody).toContain("KEY COMMERCIAL TERMS (from the brief)")
    expect(assembled.assembledBody).toContain("GOVERNING LAW RECORDED ON THE BRIEF")
    expect(assembled.assembledBody).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")

    const updated = await send(updateTemplateApi, f, f.P, {
      templateId: t1.templateId,
      baseVersion: 1,
      name: "House parties T2",
      body: "FIRM T2 MUST NOT REPLACE T1. {{partyA}}.",
      variables: [{ name: "partyA", required: true, description: "A" }],
    })
    await send(approveTemplateApi, f, f.P, { templateId: updated.template.templateId })

    const configured = await send(configureApi, f, f.P, {
      contractId: assembled.contractId,
      baseVersion: assembled.currentVersion,
      includeScheduleIds: ["warranty", "disclosure"],
      warrantySet: "title and capacity",
    })
    expect(configured.clauses.find((c) => c.clauseTypeId === "parties")?.body).toContain("FIRM T1")
    expect(configured.assembledBody).not.toContain("FIRM T2 MUST NOT REPLACE T1")
    expect(configured.assembledBody).toContain("KEY COMMERCIAL TERMS (from the brief)")
    expect(configured.assembledBody).toContain("GOVERNING LAW RECORDED ON THE BRIEF")
    expect(configured.gaps.map((g) => g.field)).not.toContain("warrantySet")
    expectErr(
      await apiErrorOf(
        send(configureApi, f, f.P, {
          contractId: assembled.contractId,
          baseVersion: configured.currentVersion,
          includeScheduleIds: ["assets"],
        })
      ),
      400,
      "invalid_schedule"
    )

    const inserted = await send(insertClauseApi, f, f.P, {
      contractId: assembled.contractId,
      baseVersion: configured.currentVersion,
      clauseTypeId: "anti_bribery",
    })
    expect(inserted.assembledBody).toContain("KEY COMMERCIAL TERMS (from the brief)")
    expect(inserted.assembledBody).toContain("SCHEDULES")
    expect(inserted.assembledBody).toContain("Stamp Act 1899 [REQUIRES VERIFICATION]")

    const notices = await send(createTemplateApi, f, f.P, {
      name: "House notices",
      clauseTypeId: "notices",
      body: "FIRM NOTICES. Deliver to {{partyA}} at {{governingCity}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "governingCity", required: true, description: "city" },
      ],
    })
    await send(approveTemplateApi, f, f.P, { templateId: notices.templateId })
    const applied = await send(applyTemplateApi, f, f.P, {
      contractId: assembled.contractId,
      templateId: notices.templateId,
      baseVersion: inserted.currentVersion,
    })
    expect(applied.assembledBody).toContain("KEY COMMERCIAL TERMS (from the brief)")
    expect(applied.assembledBody).toContain("FIRM T1")
    expect(applied.assembledBody).toContain("FIRM NOTICES")
    expect(applied.assembledBody).toContain("GOVERNING LAW RECORDED ON THE BRIEF")
    expect(applied.assembledBody).not.toContain("FIRM T2 MUST NOT REPLACE T1")
  })

  it("skips a privileged template on an internal matter and fills a custom firm-template variable as a gap", async () => {
    const f = await newFirm()
    const privileged = await send(createTemplateApi, f, f.P, {
      name: "Privileged parties",
      clauseTypeId: "parties",
      classification: "privileged",
      body: "PRIVILEGED PARTIES. {{partyA}} and {{partyB}} of {{governingCity}} on {{effectiveDate}}.",
      variables: [
        { name: "partyA", required: true, description: "A" },
        { name: "partyB", required: true, description: "B" },
        { name: "governingCity", required: true, description: "city" },
        { name: "effectiveDate", required: true, description: "date" },
      ],
    })
    await send(approveTemplateApi, f, f.P, { templateId: privileged.templateId })
    const assembled = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
    })
    expect(assembled.clauses.find((c) => c.clauseTypeId === "parties")?.provenanceKind).toBe("synthetic_seed")
    expect(assembled.assembledBody).not.toContain("PRIVILEGED PARTIES")

    const broken = await send(createTemplateApi, f, f.P, {
      name: "Confidentiality needs a secret",
      clauseTypeId: "confidentiality",
      body: "BROKEN REQUIRED {{secretCode}} and {{partyA}}.",
      variables: [
        { name: "secretCode", required: true, description: "X" },
        { name: "partyA", required: true, description: "A" },
      ],
    })
    await send(approveTemplateApi, f, f.P, { templateId: broken.templateId })
    const filled = await send(assembleApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
    })
    expect(filled.assembledBody).toContain("BROKEN REQUIRED")
    expect(filled.assembledBody).toContain(gapPlaceholder("secretCode"))
    expect(filled.gaps.find((g) => g.field === "secretCode")?.placeholder).toBe(gapPlaceholder("secretCode"))
    expect(filled.clauses.find((c) => c.clauseTypeId === "confidentiality")?.provenanceKind).toBe("firm_template")
  })

  it("keeps a privileged brief and contract above an internal-clearance associate on re-assemble", async () => {
    const f = await newFirm()
    const captured = await send(captureApi, f, f.P, {
      matterId: f.matterId,
      agreementTypeId: "nda",
      classification: "privileged",
      partyA: "A",
      partyB: "B",
      effectiveDate: "1 January 2026",
      governingCity: "Karachi",
    })
    const first = await send(assembleApi, f, f.P, { matterId: f.matterId, briefId: captured.briefId })
    expect(first.classification).toBe("privileged")
    const again = await send(assembleApi, f, f.P, { matterId: f.matterId, briefId: captured.briefId })
    expect(again.classification).toBe("privileged")
    const storedBrief = (await adminDb().collection("agreement_briefs").doc(again.briefId).get()).data()
    expect(storedBrief?.classification).toBe("privileged")
    const storedContract = (await adminDb().collection("contracts").doc(again.contractId).get()).data()
    expect(storedContract?.classification).toBe("privileged")

    const lowMint = await mintIdToken(claims(f.firmId, "associate", "internal"))
    await addMember(f.firmId, f.matterId, lowMint.uid)
    const low = { uid: lowMint.uid, token: lowMint.token }
    expectErr(await apiErrorOf(send(getBriefApi, f, low, { briefId: again.briefId })), 404, "not_found")
    expectErr(await apiErrorOf(send(getContractApi, f, low, { contractId: again.contractId })), 404, "not_found")
    expectErr(await apiErrorOf(send(exportApi, f, low, { contractId: again.contractId, format: "docx" })), 404, "not_found")
  })

  it("does not append brief-record tags on a plain Contract Maker instrument", async () => {
    const f = await newFirm()
    const created = await send(createContractApi, f, f.P, {
      matterId: f.matterId,
      contractTypeId: "nda",
      title: "Plain NDA",
      variables: {
        partyA: "Alpha (Pvt) Ltd",
        partyB: "Beta Traders",
        effectiveDate: "1 January 2026",
        governingCity: "Karachi",
        keyTerms: "Locked box",
        governingLaw: "Laws of Sindh",
        disputeForum: "Karachi",
      },
    })
    expect(created.assembledBody).not.toContain("RECORDED ON THE BRIEF")
    expect(created.assembledBody).not.toContain("KEY COMMERCIAL TERMS (from the brief)")
  })
})
