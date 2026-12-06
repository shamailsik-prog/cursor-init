import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { attestFilingChecklistForRelease } from "@/platform/d4/filingChecklistGate"
import { approverIsIndependent, lineageContributors } from "@/platform/d4/independentApproval"
import type { CanonicalFilingRelease } from "@/platform/d4/canonicalFilingRelease"
import { assessCanonicalFilingRelease, FilingPrerequisiteError } from "@/services/d4-3/canonicalFilingDraft"
import { completeFilingProduced } from "@/functions/test/filingChecklistFixture"

/**
 * Pins each filing id source on its own. A mutant that drops one comparison,
 * flips an equality, skips a trim, or treats a missing editor as fatal, fails
 * one of these cases: author (M1, M15), recorded author (M6, M8, M9, M11),
 * last editor (M12, M13), equality and trim (M3, M4, M5, M18, M19, M20).
 */

const TYPE = "constitutional_petition_199"
const TITLE = "Petition against the impugned order"
const BODY = "The petitioner relies on 2099 SCMR 7 for the rule that the period runs from knowledge of the order."
const AT = "2026-11-24T00:00:00.000Z"
const hash = createHash("sha256").update(BODY, "utf8").digest("hex")

function release(over: Partial<CanonicalFilingRelease> = {}): CanonicalFilingRelease {
  const produced = completeFilingProduced(TYPE, "approver")
  if (!produced) throw new Error("synthetic filing checklist missing")
  return {
    status: "approved",
    locked: true,
    currentVersion: 1,
    approvedVersion: 1,
    approvedBy: "approver",
    authorId: "author",
    recordedAuthorId: "author",
    editorId: "editor",
    contributorIds: ["author", "editor"],
    approvedBodySha256: hash,
    currentBodySha256: hash,
    title: TITLE,
    documentTypeId: TYPE,
    gate: {
      version: 1,
      bodySha256: hash,
      status: "OK",
      resultId: "result-1",
      overridden: false,
      temporalAllOk: true,
    },
    override: null,
    filingChecklist: attestFilingChecklistForRelease(TYPE, produced, "approver", AT),
    ...over,
  }
}

function refusal(row: CanonicalFilingRelease): string | undefined {
  try {
    assessCanonicalFilingRelease(row, BODY, TITLE)
    return undefined
  } catch (err) {
    if (err instanceof FilingPrerequisiteError) return err.code
    throw err
  }
}

describe("lineage contributors", () => {
  const versions = [
    { version: 1, createdBy: "A", kind: "create" },
    { version: 2, createdBy: "B", kind: "save" },
    { version: 3, createdBy: "C", kind: "save" },
    { version: 4, createdBy: "D", kind: "restore", restoredFrom: 2 },
  ]

  it("includes every editor up to a saved version", () => {
    expect(lineageContributors("A", versions, 3)).toEqual(["A", "B", "C"])
  })

  it("follows a restore to that version's editors and leaves the abandoned version out", () => {
    expect(lineageContributors("A", versions, 4)).toEqual(["A", "B", "D"])
  })

  it("returns null when a restore names no source or an editor id is empty", () => {
    expect(lineageContributors("A", [{ version: 2, createdBy: "D", kind: "restore" }], 2)).toBeNull()
    expect(lineageContributors("A", [{ version: 1, createdBy: "  ", kind: "create" }], 1)).toBeNull()
  })
})

describe("approver identity, one source at a time", () => {
  it("refuses the author when the last editor is someone else (M1, M3, M9)", () => {
    expect(approverIsIndependent("author", { authorUid: "author", editorUid: "editor", contributorUids: ["editor"] })).toBe(false)
  })

  it("refuses the last editor when the author is someone else (M5, M13)", () => {
    expect(approverIsIndependent("editor", { authorUid: "author", editorUid: "editor", contributorUids: ["author"] })).toBe(false)
  })

  it("refuses the recorded author when the draft author and the editor differ (M4, M6, M8)", () => {
    expect(
      approverIsIndependent("recorded", {
        authorUid: "author",
        recordedAuthorUid: "recorded",
        editorUid: "editor",
        contributorUids: ["author", "editor"],
      })
    ).toBe(false)
  })

  it("refuses an earlier contributor who is neither the author nor the last editor (M20)", () => {
    expect(
      approverIsIndependent("earlier", {
        authorUid: "author",
        recordedAuthorUid: "author",
        editorUid: "editor",
        contributorUids: ["author", "earlier", "editor"],
      })
    ).toBe(false)
  })

  it("allows a partner who is none of those ids", () => {
    expect(
      approverIsIndependent("approver", {
        authorUid: "author",
        recordedAuthorUid: "author",
        editorUid: "editor",
        contributorUids: ["author", "editor"],
      })
    ).toBe(true)
  })

  it("trims ids and refuses a blank approver (M18, M19)", () => {
    expect(approverIsIndependent("approver", { authorUid: " approver ", editorUid: "editor" })).toBe(false)
    expect(approverIsIndependent("  ", { authorUid: "author", editorUid: "editor" })).toBe(false)
  })

  it("refuses when both author ids are empty, even if an editor is named (M11)", () => {
    expect(approverIsIndependent("approver", { authorUid: "", recordedAuthorUid: " ", editorUid: "editor" })).toBe(false)
  })

  it("requires an editor id only when the approval call asks for one (M12)", () => {
    expect(approverIsIndependent("approver", { authorUid: "author", editorUid: "" }, { editorRequired: true })).toBe(false)
    expect(approverIsIndependent("approver", { authorUid: "author", editorUid: "" })).toBe(true)
  })
})

describe("filing re-check of the same ids", () => {
  it("refuses when the approver is the author and the recorded author is someone else", () => {
    expect(refusal(release({ authorId: "approver", recordedAuthorId: "other", editorId: "editor", contributorIds: ["other", "editor"] }))).toBe(
      "independent_approver_required"
    )
  })

  it("refuses when only the recorded author matches", () => {
    expect(refusal(release({ authorId: "author", recordedAuthorId: "approver", editorId: "editor", contributorIds: ["author", "editor"] }))).toBe(
      "independent_approver_required"
    )
  })

  it("refuses when only the last editor matches", () => {
    expect(refusal(release({ authorId: "author", recordedAuthorId: "author", editorId: "approver", contributorIds: ["author"] }))).toBe(
      "independent_approver_required"
    )
  })

  it("refuses when only a lineage contributor matches", () => {
    expect(
      refusal(release({ authorId: "author", recordedAuthorId: "author", editorId: "editor", contributorIds: ["author", "approver", "editor"] }))
    ).toBe("independent_approver_required")
  })

  it("refuses when the stored contributor list matches and the recomputed lineage does not", () => {
    expect(refusal(release({ contributorIds: ["author", "editor"], recordedContributorIds: ["approver"] }))).toBe("independent_approver_required")
  })

  it("refuses a release whose lineage could not be proved", () => {
    expect(refusal(release({ lineageUnproven: true, contributorIds: undefined }))).toBe("independent_approver_required")
  })

  it("refuses when the recorded author is absent and the draft author is the approver", () => {
    expect(refusal(release({ authorId: "approver", recordedAuthorId: undefined, editorId: "editor", contributorIds: ["editor"] }))).toBe(
      "independent_approver_required"
    )
  })

  it("refuses when both author ids are blank", () => {
    expect(refusal(release({ authorId: "", recordedAuthorId: "", editorId: "editor", contributorIds: ["editor"] }))).toBe(
      "independent_approver_required"
    )
  })

  it("accepts a different partner when the last editor id is absent", () => {
    const assessed = assessCanonicalFilingRelease(
      release({ editorId: "", contributorIds: ["author"], recordedAuthorId: "author" }),
      BODY,
      TITLE
    )
    expect(assessed.citationStatus).toBe("OK")
  })

  it("accepts a partner outside the lineage", () => {
    expect(assessCanonicalFilingRelease(release(), BODY, TITLE).citationStatus).toBe("OK")
  })
})
