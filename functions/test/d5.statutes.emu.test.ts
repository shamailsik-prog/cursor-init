import { afterEach, describe, expect, it } from "vitest"
import { adminDb } from "../src/admin"
import { STATUTE_PINS } from "../src/d5/types"
import { resetStatuteLibraryForTests, setStatuteLibraryForTests } from "../src/d5/statuteLibrary"
import { ApiError, apiErrorOf, viaApi } from "./api"
import {
  MemoryStatuteLibrary,
  SYNTHETIC_SECTION_ID,
  SYNTHETIC_STATUTE,
  SYNTHETIC_V1_TEXT,
  SYNTHETIC_V2_TEXT,
  syntheticLibrary,
} from "./d5.memoryStatuteLibrary"
import { EMULATORS, mintIdToken, uniq } from "./emu"

const searchApi = viaApi<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>("searchStatutes")
const getStatuteApi = viaApi<{ statute: { id: string; name: string }; tree: Array<{ kind: string; label: string; sectionId?: string }> }>("getStatute")
const getSectionApi = viaApi<Record<string, unknown>>("getSection")
const amendmentsApi = viaApi<{ sectionId: string; versions: Array<{ versionNo: number; amendingInstrument: { title: string | null } | null }> }>("getAmendments")
const diffApi = viaApi<{
  status?: string
  reason?: string
  ops?: Array<{ type: string; text: string }>
  toInstrument?: { title: string | null } | null
}>("diffSectionVersions")
const pinApi = viaApi<{ pinId: string; sectionId: string; matterId: string }>("pinStatuteSection")

const claims = (firmId: string, role: string, clearanceLevel = "privileged-restricted") => ({ firmId, role, clearanceLevel })

afterEach(() => {
  resetStatuteLibraryForTests()
})

describe.skipIf(!EMULATORS)("Module 22 statutes viewer", () => {
  async function firm(): Promise<{ firmId: string; matterId: string; partner: { uid: string; token: string }; intern: { uid: string; token: string } }> {
    const firmId = uniq("firm")
    await adminDb().collection("firms").doc(firmId).set({ name: "F", plan: "internal" })
    const partner = await mintIdToken(claims(firmId, "partner"))
    const intern = await mintIdToken(claims(firmId, "intern"))
    const matterId = uniq("matter")
    await adminDb().collection("matters").doc(matterId).set({ firmId, title: "M", classification: "internal" })
    await adminDb()
      .collection("matter_members")
      .doc(`${matterId}_${partner.uid}`)
      .set({ firmId, matterId, userId: partner.uid, classification: "internal" })
    setStatuteLibraryForTests(syntheticLibrary())
    return { firmId, matterId, partner, intern }
  }

  it("searches by Act and by section against the corpus store", async () => {
    const { firmId, partner } = await firm()
    const byAct = await searchApi({ token: partner.token, data: { firmId, act: "Synthetic Penal" } } as never)
    expect(byAct.items.some((row) => row.id === SYNTHETIC_STATUTE.id || (row.statute as { id?: string } | undefined)?.id === SYNTHETIC_STATUTE.id)).toBe(true)
    const bySection = await searchApi({ token: partner.token, data: { firmId, section: "489-F" } } as never)
    expect(bySection.items.some((row) => row.sectionId === SYNTHETIC_SECTION_ID)).toBe(true)
  })

  it("returns the Act > Part > Chapter > Section tree without inventing a corpus UUID", async () => {
    const { firmId, partner } = await firm()
    const out = await getStatuteApi({ token: partner.token, data: { firmId, statuteId: SYNTHETIC_STATUTE.id } } as never)
    expect(out.statute.name).toBe(SYNTHETIC_STATUTE.name)
    expect(out.tree.map((n) => n.kind)).toEqual(["act", "part", "chapter", "section"])
    expect(out.tree.every((n) => String((n as { id?: string }).id ?? "").startsWith("node:"))).toBe(true)
    const section = out.tree.find((n) => n.kind === "section")
    expect(section?.label).toBe("489-F")
    expect(section?.sectionId).toBe(SYNTHETIC_SECTION_ID)
  })

  it("Test 16 shape: as at 2015 returns the 2015-era corpus text; omitted asAt is current; missing dates stay missing", async () => {
    const { firmId, partner } = await firm()
    const in2015 = await getSectionApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID, asAt: "2015-03-01" } } as never)
    expect(in2015.status).toBe("ok")
    expect((in2015.version as { text: string }).text).toBe(SYNTHETIC_V1_TEXT)
    expect((in2015.version as { text: string }).text).not.toContain("2018-amended")

    const current = await getSectionApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID } } as never)
    expect(current.status).toBe("ok")
    expect(current.current).toBe(true)
    expect((current.version as { text: string }).text).toBe(SYNTHETIC_V2_TEXT)

    const missing = await getSectionApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID, asAt: "2008-01-01" } } as never)
    expect(missing.status).toBe("missing")
    expect(missing.reason).toBe("no_version_for_date")
    expect(missing).not.toHaveProperty("version")
  })

  it("diffs two corpus versions and names the 2018 amending instrument", async () => {
    const { firmId, partner } = await firm()
    const trail = await amendmentsApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID } } as never)
    expect(trail.versions.map((v) => v.versionNo)).toEqual([1, 2])
    expect(trail.versions[1]?.amendingInstrument?.title).toBe("Synthetic 2018 amendment")
    const diff = await diffApi({
      token: partner.token,
      data: { firmId, sectionId: SYNTHETIC_SECTION_ID, fromVersion: "1", toVersion: "2" },
    } as never)
    expect(diff.status).toBe("ok")
    expect(diff.toInstrument?.title).toBe("Synthetic 2018 amendment")
    const added = (diff.ops ?? []).filter((op) => op.type === "add").map((op) => op.text).join("")
    const deleted = (diff.ops ?? []).filter((op) => op.type === "del").map((op) => op.text).join("")
    expect(added).toContain("2018")
    expect(added).toContain("amended")
    expect(deleted).toContain("2015")
    expect(deleted).toContain("era")
  })

  it("refuses a diff of a version the corpus does not have", async () => {
    const { firmId, partner } = await firm()
    const err = await apiErrorOf(
      diffApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID, fromVersion: "1", toVersion: "9" } } as never)
    )
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 404, code: "version_missing" })
  })

  it("returns flagged missing with no text when a diff side is unusable the way getSection is", async () => {
    const { firmId, partner } = await firm()
    const base = syntheticLibrary()
    const section = (await base.getSection(SYNTHETIC_SECTION_ID))!
    const weak = {
      ...section,
      versions: section.versions.map((v) => (v.versionNo === 1 ? { ...v, versionConfidence: 0.4 } : v)),
    }
    setStatuteLibraryForTests(new MemoryStatuteLibrary([SYNTHETIC_STATUTE], [weak]))
    const asAt = await getSectionApi({ token: partner.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID, asAt: "2015-03-01" } } as never)
    expect(asAt).toMatchObject({ status: "missing", reason: "unusable_confidence" })
    const diff = await diffApi({
      token: partner.token,
      data: { firmId, sectionId: SYNTHETIC_SECTION_ID, fromVersion: "1", toVersion: "2" },
    } as never)
    expect(diff).toMatchObject({ status: "missing", reason: "unusable_confidence" })
    expect(diff).not.toHaveProperty("ops")
    expect(JSON.stringify(diff)).not.toContain(SYNTHETIC_V1_TEXT)
    expect(JSON.stringify(diff)).not.toContain(SYNTHETIC_V2_TEXT)
  })

  it("rejects a non-UUID section id as invalid_query", async () => {
    const { firmId, partner } = await firm()
    const err = await apiErrorOf(
      getSectionApi({ token: partner.token, data: { firmId, sectionId: "not-a-uuid" } } as never)
    )
    expect(err).toMatchObject({ status: 400, code: "invalid_query" })
  })

  it("honours jurisdiction on section search", async () => {
    const { firmId, partner } = await firm()
    const punjab = await searchApi({ token: partner.token, data: { firmId, section: "489-F", jurisdiction: "Punjab" } } as never)
    expect(punjab.items).toEqual([])
    const federal = await searchApi({ token: partner.token, data: { firmId, section: "489-F", jurisdiction: "Federal" } } as never)
    expect(federal.items.some((row) => row.sectionId === SYNTHETIC_SECTION_ID)).toBe(true)
  })

  it("pins a section to a matter without copying statute text, and denies an intern", async () => {
    const { firmId, matterId, partner, intern } = await firm()
    const internErr = await apiErrorOf(
      getSectionApi({ token: intern.token, data: { firmId, sectionId: SYNTHETIC_SECTION_ID } } as never)
    )
    expect(internErr).toMatchObject({ status: 403, code: "intern_channel_denied" })
    const internPin = await apiErrorOf(
      pinApi({ token: intern.token, data: { firmId, matterId, sectionId: SYNTHETIC_SECTION_ID } } as never)
    )
    expect(internPin).toMatchObject({ status: 403, code: "intern_channel_denied" })

    const pin = await pinApi({
      token: partner.token,
      data: { firmId, matterId, sectionId: SYNTHETIC_SECTION_ID, asAt: "2015-03-01" },
    } as never)
    const row = (await adminDb().collection(STATUTE_PINS).doc(pin.pinId).get()).data()
    expect(row?.firmId).toBe(firmId)
    expect(row?.matterId).toBe(matterId)
    expect(row?.sectionId).toBe(SYNTHETIC_SECTION_ID)
    expect(row).not.toHaveProperty("text")
  })

  it("does not fabricate a section the corpus does not hold", async () => {
    const { firmId, partner } = await firm()
    const err = await apiErrorOf(
      getSectionApi({ token: partner.token, data: { firmId, sectionId: "99999999-9999-4999-8999-999999999999" } } as never)
    )
    expect(err).toMatchObject({ status: 404, code: "not_found" })
  })
})
