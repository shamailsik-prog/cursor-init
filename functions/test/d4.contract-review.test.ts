import { describe, expect, it } from "vitest"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { unifiedDiff, renderDiff } from "../src/d4/contractReview/diff"
import { detectRiskFlags, jurisdictionBucket } from "../src/d4/contractReview/flags"
import { buildMemorandum } from "../src/d4/contractReview/memorandum"
import { segmentAndMap } from "../src/d4/contractReview/segment"
import { assertSafeReviewUpload } from "../src/d4/contractReview/source"
import { REVIEW_VERIFICATION_LABEL } from "../src/d4/contractReview/types"
import { applyHints, optionalMappingHints } from "../src/d4/contractReview/aiFallback"
import { HttpError } from "../src/http/errors"

const RISKY = `THIS AGREEMENT is made BETWEEN Alpha (Pvt) Ltd AND Beta Traders.

1. Indemnity
The Consultant shall indemnify the Company against all losses without limit.

2. Term
This Agreement continues until terminated and shall automatically renew for successive one-year terms.

3. Non-compete
The Consultant shall not compete with the Company worldwide in perpetuity in any business.

4. Governing law
This Agreement is governed by the laws of England and Wales. The courts of Karachi shall have exclusive jurisdiction.

5. Termination
The Company may terminate this Agreement immediately without cause and without notice.
`

function clearKeys(): void {
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

describe("Module 26 clause segmentation", () => {
  it("keeps wrapped sentence-case prose in the clause body", () => {
    const clauses = segmentAndMap(
      `1. Indemnity\nThe Consultant shall indemnify the Company against all losses\nwithout limit and without any cap.\n`
    )
    const indemnity = clauses.find((c) => c.clauseTypeId === "indemnity")
    expect(indemnity?.body).toMatch(/shall indemnify/)
    expect(indemnity?.body).toMatch(/without limit/)
    expect(clauses.filter((c) => /without limit/i.test(c.heading))).toHaveLength(0)
  })

  it("M14: maps numbered headings onto the Module 25 catalogue", () => {
    const clauses = segmentAndMap(RISKY)
    const types = clauses.map((c) => c.clauseTypeId)
    expect(types).toContain("indemnity")
    expect(types).toContain("term")
    expect(types).toContain("non_compete")
    expect(types).toContain("governing_law")
    expect(types).toContain("termination")
  })
})

describe("Module 26 risk flags", () => {
  it("keeps a distinct missing-clause flag for each unmapped standard type", () => {
    const flags = detectRiskFlags([], null)
    const missing = flags.filter((f) => f.kind === "missing_standard_clause")
    expect(missing.length).toBeGreaterThanOrEqual(8)
    expect(new Set(missing.map((f) => f.id)).size).toBe(missing.length)
    expect(missing.map((f) => f.clauseTypeId).sort()).toEqual(
      [
        "counterparts",
        "dispute_resolution_arbitration",
        "governing_law",
        "indemnity",
        "limitation_of_liability",
        "parties",
        "stamp_duty",
        "termination",
      ].sort()
    )
  })

  it("F01: maps Pakistani cities and provinces to pakistan and does not flag a domestic law/forum pair", () => {
    for (const place of ["Karachi", "Lahore", "Islamabad", "Sindh", "Punjab", "KP", "Balochistan", "ICT", "the Islamic Republic of Pakistan"]) {
      expect(jurisdictionBucket(place)).toBe("pakistan")
    }
    const domestic = [
      `1. Governing law\nThis Agreement is governed by the laws of Pakistan. The courts of Karachi shall have exclusive jurisdiction.\n`,
      `1. Governing law\nThis Agreement is governed by the laws of the Islamic Republic of Pakistan. The courts of Islamabad shall have exclusive jurisdiction.\n`,
      `1. Governing law\nThis Agreement is governed by the laws of Pakistan. The courts of Lahore shall have exclusive jurisdiction.\n`,
    ]
    for (const body of domestic) {
      const flags = detectRiskFlags(segmentAndMap(body), "services_agreement")
      expect(flags.some((f) => f.kind === "governing_law_forum_mismatch")).toBe(false)
    }
  })

  it("M01: a mutual indemnity is not one-sided", () => {
    const flags = detectRiskFlags(
      segmentAndMap(`1. Indemnity\nEach Party shall indemnify the other against third-party claims.\n`),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "one_sided_indemnity")).toBe(false)
  })

  it("M02: a time-limited territorial non-compete is not a broad restraint", () => {
    const flags = detectRiskFlags(
      segmentAndMap(
        `1. Non-compete\nThe Consultant shall not compete with the Company in Karachi for twelve months in the software business.\n`
      ),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "non_compete_scope")).toBe(false)
  })

  it("M05: a numeric liability cap is not an uncapped-liability flag", () => {
    const flags = detectRiskFlags(
      segmentAndMap(
        `1. Limitation of liability\nThe aggregate liability of either party shall not exceed the fees paid in the twelve months before the claim.\n`
      ),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "uncapped_liability")).toBe(false)
  })

  it("M06: either-party termination on notice is not unusual termination", () => {
    const flags = detectRiskFlags(
      segmentAndMap(`1. Termination\nEither party may terminate this Agreement on thirty days' written notice.\n`),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "unusual_termination")).toBe(false)
  })

  it("M07: automatic renewal still flags", () => {
    const flags = detectRiskFlags(
      segmentAndMap(`1. Term\nThis Agreement shall automatically renew for successive one-year terms.\n`),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "auto_renewal")).toBe(true)
  })

  it("M08: missing stamp duty or execution still flags when neither is mapped", () => {
    const flags = detectRiskFlags(segmentAndMap(`1. Parties\nAlpha and Beta.\n`), "services_agreement")
    expect(flags.some((f) => f.kind === "missing_stamp_duty_or_execution")).toBe(true)
  })

  it("M11: a one-way consultant indemnity still flags", () => {
    const flags = detectRiskFlags(
      segmentAndMap(`1. Indemnity\nThe Consultant shall indemnify the Company against all losses.\n`),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "one_sided_indemnity")).toBe(true)
  })

  it("M13: English law with a Karachi forum still flags a mismatch", () => {
    const flags = detectRiskFlags(
      segmentAndMap(
        `1. Governing law\nThis Agreement is governed by the laws of England and Wales. The courts of Karachi shall have exclusive jurisdiction.\n`
      ),
      "services_agreement"
    )
    expect(flags.some((f) => f.kind === "governing_law_forum_mismatch")).toBe(true)
  })

  it("M20: executable upload MIME types are refused as 415", () => {
    expect(() => assertSafeReviewUpload("application/x-msdownload")).toThrow(HttpError)
    try {
      assertSafeReviewUpload("application/x-msdownload")
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError)
      expect((err as HttpError).status).toBe(415)
      expect((err as HttpError).code).toBe("unsupported_media_type")
    }
    expect(() => assertSafeReviewUpload("text/plain")).not.toThrow()
  })

  it("flags a governing-law / forum mismatch when the two sit in separate clauses", () => {
    const clauses = segmentAndMap(
      `1. Governing law\nThis Agreement is governed by the laws of England and Wales.\n\n2. Jurisdiction\nThe courts of Karachi shall have exclusive jurisdiction.\n`
    )
    const flags = detectRiskFlags(clauses, "services_agreement")
    expect(flags.some((f) => f.kind === "governing_law_forum_mismatch")).toBe(true)
  })

  it("flags one-sided indemnity, uncapped liability, auto-renewal, non-compete, forum mismatch, unusual termination and missing stamp", () => {
    const clauses = segmentAndMap(RISKY)
    const flags = detectRiskFlags(clauses, "services_agreement")
    const kinds = new Set(flags.map((f) => f.kind))
    expect(kinds.has("one_sided_indemnity")).toBe(true)
    expect(kinds.has("uncapped_liability")).toBe(true)
    expect(kinds.has("auto_renewal")).toBe(true)
    expect(kinds.has("non_compete_scope")).toBe(true)
    expect(kinds.has("governing_law_forum_mismatch")).toBe(true)
    expect(kinds.has("unusual_termination")).toBe(true)
    expect(kinds.has("missing_stamp_duty_or_execution")).toBe(true)
    expect(kinds.has("missing_standard_clause")).toBe(true)
    for (const flag of flags) {
      expect(flag.lawPoint.requiresVerification).toBe(true)
      expect(flag.lawPoint.citation).toBeNull()
      expect(flag.lawPoint.text).toContain(REVIEW_VERIFICATION_LABEL)
      expect(flag.excerpt.length).toBeGreaterThan(0)
      expect(flag.rationale.length).toBeGreaterThan(0)
    }
  })
})

describe("Module 26 clause map compare", () => {
  it("the lawyer-journey compare pair reports a removed non_compete mapping", () => {
    const left = segmentAndMap(
      "1. Indemnity\nThe Consultant shall indemnify the Company against all losses without limit.\n2. Term\nThis Agreement shall automatically renew for successive one-year terms.\n3. Non-compete\nThe Consultant shall not compete worldwide and in perpetuity."
    )
    const right = segmentAndMap(
      "1. Indemnity\nEach Party shall indemnify the other against third-party claims.\n2. Term\nThis Agreement continues until 31 December 2027."
    )
    const leftTypes = new Map(left.map((c) => [c.clauseTypeId, c]))
    const rightTypes = new Map(right.map((c) => [c.clauseTypeId, c]))
    const changes: Array<{ clauseTypeId: string | null; change: string }> = []
    for (const [id, clause] of leftTypes) {
      const other = rightTypes.get(id)
      if (!other) changes.push({ clauseTypeId: id, change: "removed" })
      else if (other.heading !== clause.heading) changes.push({ clauseTypeId: id, change: "heading_changed" })
    }
    for (const [id] of rightTypes) {
      if (!leftTypes.has(id)) changes.push({ clauseTypeId: id, change: "added" })
    }
    expect(left.map((c) => c.clauseTypeId)).toContain("non_compete")
    expect(right.map((c) => c.clauseTypeId)).not.toContain("non_compete")
    expect(changes.some((row) => row.clauseTypeId === "non_compete" && row.change === "removed")).toBe(true)
  })
})

describe("Module 26 redline diff", () => {
  it("renders a unified diff of current text against a firm template", () => {
    const hunks = unifiedDiff("The Consultant shall indemnify the Company.", "Each Party shall indemnify the other.")
    const rendered = renderDiff(hunks)
    expect(rendered).toContain("-The Consultant shall indemnify the Company.")
    expect(rendered).toContain("+Each Party shall indemnify the other.")
  })
})

describe("Module 26 memorandum", () => {
  it("is a contract_review_memo with verification labels and no invented citations", () => {
    const clauses = segmentAndMap(RISKY)
    const flags = detectRiskFlags(clauses, "nda")
    const body = buildMemorandum({
      title: "Review of the other side's NDA",
      matterId: "matter-1",
      contractTypeId: "nda",
      classification: "internal",
      source: {
        kind: "text",
        documentId: null,
        contractId: null,
        filename: null,
        mimeType: "text/plain",
        extraction: "plain_text",
      },
      analysisSource: "rule_fallback",
      clauses,
      flags,
      redlines: [
        {
          flagId: "missing_standard_clause:none",
          clauseTypeId: "stamp_duty",
          available: false,
          reason: "no_firm_template",
          templateId: null,
          templateVersion: null,
          currentExcerpt: "",
          suggestedBody: null,
          diff: [],
        },
      ],
    })
    expect(body).toContain("CONTRACT REVIEW MEMORANDUM")
    expect(body).toContain("contract_review_memo")
    expect(body).toContain(REVIEW_VERIFICATION_LABEL)
    expect(body).toContain("firm templates only")
    expect(body).not.toMatch(/PLD \d{4}/)
  })

  it("M16: every law point stays unverified and the memo names the document type", () => {
    const clauses = segmentAndMap(RISKY)
    const flags = detectRiskFlags(clauses, "nda")
    expect(flags.length).toBeGreaterThan(0)
    for (const flag of flags) {
      expect(flag.lawPoint.requiresVerification).toBe(true)
      expect(flag.lawPoint.citation).toBeNull()
      expect(flag.lawPoint.text).toContain(REVIEW_VERIFICATION_LABEL)
    }
    const nonCompete = flags.find((f) => f.kind === "non_compete_scope")
    expect(nonCompete?.lawPoint.text).toMatch(/Contract Act 1872 s\.27/)
    expect(nonCompete?.lawPoint.text).not.toMatch(/reasonableness/)
    const body = buildMemorandum({
      title: "Review of the other side's NDA",
      matterId: "matter-1",
      contractTypeId: "nda",
      classification: "internal",
      source: {
        kind: "text",
        documentId: null,
        contractId: null,
        filename: null,
        mimeType: "text/plain",
        extraction: "plain_text",
      },
      analysisSource: "rule_fallback",
      clauses,
      flags,
      redlines: [],
    })
    expect(body).toContain("CONTRACT REVIEW MEMORANDUM")
    expect(body).toContain(REVIEW_VERIFICATION_LABEL)
    expect(body).not.toMatch(/PLD \d{4}/)
  })
})

describe("Module 26 AI fallback", () => {
  it("uses the rule-based path when provider keys are cleared", () => {
    clearKeys()
    const result = optionalMappingHints({
      headings: ["Indemnity"],
      classification: "internal",
      useAi: true,
    })
    expect(result.source).toBe("rule_fallback")
    expect(result.hints).toEqual([])
    const mapped = applyHints(
      [{ index: 0, clauseTypeId: null as null, mappingSource: "unmapped" as const }],
      result.hints
    )
    expect(mapped[0]?.clauseTypeId).toBeNull()
  })
})
