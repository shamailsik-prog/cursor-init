/**
 * Deterministic Ghost Writer fallback: court-ready Pakistani structure from
 * matter sources only. No provider. Authorities are inserted only from pins
 * that carry a locator. Everything else is labelled [REQUIRES VERIFICATION].
 */

import { REQUIRES_VERIFICATION, type GenerationSources } from "./types"
import type { DraftFamilyId } from "./families"

const BANNER =
  "AI-generated working draft. Human review is required before export or filing. This instrument is not filed and is not transmitted to any court or third party."

function factsBlock(sources: GenerationSources): string {
  const lines: string[] = []
  if (sources.facts.title.trim() !== "") lines.push(`Matter title (from the file): ${sources.facts.title.trim()}`)
  if (sources.facts.parties.length > 0) lines.push(`Parties on the record: ${sources.facts.parties.join("; ")}.`)
  if (sources.facts.extra.trim() !== "") lines.push(sources.facts.extra.trim())
  for (const doc of sources.vault) {
    const name = doc.title || doc.filename || doc.documentId
    lines.push(`Vault document ${name} (id ${doc.documentId}).`)
    if (doc.excerpt.trim() !== "") lines.push(doc.excerpt.trim())
  }
  return lines.length > 0 ? lines.join("\n") : `No pleaded facts were supplied from the matter file. ${REQUIRES_VERIFICATION}`
}

function casePinLine(pin: GenerationSources["citationPins"][number]): string {
  const core = `${pin.citation} at ${pin.locator}.`
  if (pin.verified === true) return core
  return `${core} ${REQUIRES_VERIFICATION}`
}

function statutePinLine(pin: GenerationSources["statutePins"][number]): string {
  const asAt = pin.asAt ? ` as at ${pin.asAt}` : ""
  const instrument = pin.instrument ? ` ${pin.instrument}` : ""
  return `Section ${pin.sectionNumber}${instrument} (statute ${pin.statuteId}${asAt}), locator ${pin.locator}.`
}

function authorityBlock(sources: GenerationSources): string {
  const rows: string[] = []
  for (const pin of sources.citationPins) rows.push(casePinLine(pin))
  for (const pin of sources.statutePins) rows.push(statutePinLine(pin))
  if (rows.length === 0) {
    return `No case-law or statute pin with a locator was selected. No authority is cited. ${REQUIRES_VERIFICATION}`
  }
  return rows.map((row, i) => `${i + 1}. ${row}`).join("\n")
}

function groundsFromPins(sources: GenerationSources): string {
  const pins = [...sources.citationPins, ...sources.statutePins]
  if (pins.length === 0) {
    return `That the grounds of law cannot be developed without a pinned authority and locator. ${REQUIRES_VERIFICATION}`
  }
  return pins
    .map((pin, i) => {
      if ("citation" in pin) {
        if (pin.verified === true) {
          return `That the ${ordinal(i + 1)} ground rests on ${pin.citation} at ${pin.locator}, as pinned on this matter.`
        }
        return `That the ${ordinal(i + 1)} ground rests on ${pin.citation} at ${pin.locator}. ${REQUIRES_VERIFICATION}`
      }
      const instrument = pin.instrument ? ` ${pin.instrument}` : ""
      return `That the ${ordinal(i + 1)} ground rests on Section ${pin.sectionNumber}${instrument} (locator ${pin.locator}), as pinned on this matter.`
    })
    .join("\n")
}

function ordinal(n: number): string {
  const v = n % 100
  if (v >= 11 && v <= 13) return `${n}th`
  if (n % 10 === 1) return `${n}st`
  if (n % 10 === 2) return `${n}nd`
  if (n % 10 === 3) return `${n}rd`
  return `${n}th`
}

function wrap(title: string, body: string): string {
  return `${BANNER}\n\n${title}\n\n${body.trim()}\n`
}

export function renderFallback(familyId: DraftFamilyId, sources: GenerationSources): { title: string; body: string } {
  const facts = factsBlock(sources)
  const authorities = authorityBlock(sources)
  const grounds = groundsFromPins(sources)
  switch (familyId) {
    case "plaint":
      return {
        title: `Plaint — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "IN THE COURT OF COMPETENT JURISDICTION",
          [
            "PLAINT",
            "",
            "FACTS",
            facts,
            "",
            "QUESTIONS OF LAW / ISSUES",
            `The questions of law are confined to the pinned authorities below. ${REQUIRES_VERIFICATION}`,
            "",
            "MAINTAINABILITY / JURISDICTION",
            `Jurisdiction and maintainability are taken from the matter file only. ${REQUIRES_VERIFICATION}`,
            "",
            "GROUNDS",
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "PRAYER",
            "It is therefore most respectfully prayed that this Honourable Court may be pleased to grant the relief that follows from the facts pleaded above, and such other relief as may be just.",
            "",
            "VERIFICATION",
            "Verified that the contents of this plaint are true to the deponent's knowledge from the matter file.",
          ].join("\n")
        ),
      }
    case "written_statement":
      return {
        title: `Written statement — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "IN THE COURT OF COMPETENT JURISDICTION",
          [
            "WRITTEN STATEMENT",
            "",
            "PRELIMINARY OBJECTIONS",
            `Taken from the matter file only. ${REQUIRES_VERIFICATION}`,
            "",
            "PARA-WISE REPLY",
            facts,
            "",
            "GROUNDS",
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "PRAYER",
            "It is prayed that the claim be dismissed with costs.",
            "",
            "VERIFICATION",
            "Verified from the matter file.",
          ].join("\n")
        ),
      }
    case "bail_application":
      return {
        title: `Bail application — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "IN THE COURT OF COMPETENT JURISDICTION",
          [
            "APPLICATION FOR BAIL",
            "",
            "FACTS",
            facts,
            "",
            "GROUNDS",
            `That the Applicant is a law-abiding and respectable citizen with no prior antecedents on the matter file. ${REQUIRES_VERIFICATION}`,
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "PRAYER",
            "It is therefore most respectfully prayed that the Applicant be admitted to bail.",
            "",
            "VERIFICATION",
            "Verified from the matter file.",
          ].join("\n")
        ),
      }
    case "application_cpc":
      return {
        title: `Application under the CPC — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "IN THE COURT OF COMPETENT JURISDICTION",
          [
            "APPLICATION",
            "",
            "FACTS",
            facts,
            "",
            "GROUNDS",
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "PRAYER",
            "It is therefore prayed that this Honourable Court may be pleased to allow this application.",
            "",
            "VERIFICATION",
            "Verified from the matter file.",
          ].join("\n")
        ),
      }
    case "application_crpc":
      return {
        title: `Application under the CrPC — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "IN THE COURT OF COMPETENT JURISDICTION",
          [
            "APPLICATION",
            "",
            "FACTS",
            facts,
            "",
            "GROUNDS",
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "PRAYER",
            "It is therefore prayed that this Honourable Court may be pleased to allow this application.",
            "",
            "VERIFICATION",
            "Verified from the matter file.",
          ].join("\n")
        ),
      }
    case "legal_notice":
      return {
        title: `Legal notice — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "LEGAL NOTICE",
          [
            "Subject: Notice arising from the matter file",
            "",
            "Respected Sir",
            "",
            facts,
            "",
            "The addressee is called upon to act on the facts above. Authorities, if any, are only those pinned with a locator:",
            authorities,
            "",
            "An early action shall be highly appreciated.",
            "",
            "Yours faithfully.",
          ].join("\n")
        ),
      }
    case "reply":
      return {
        title: `Reply — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "REPLY",
          [
            "Subject: Reply arising from the matter file",
            "",
            facts,
            "",
            "GROUNDS",
            grounds,
            "",
            "AUTHORITIES RELIED UPON (pinned, with locators)",
            authorities,
            "",
            "The sender's position is confined to the facts and pins above.",
          ].join("\n")
        ),
      }
    case "affidavit":
      return {
        title: `Affidavit — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "AFFIDAVIT",
          [
            "I, the deponent, do hereby solemnly affirm and declare as under:",
            "",
            facts,
            "",
            "That the facts above are true to my knowledge from the matter file.",
            "",
            "AUTHORITIES REFERRED TO (pinned, with locators)",
            authorities,
            "",
            "DEPONENT",
            "",
            "VERIFICATION",
            "Verified at the place and on the date to be filled by the deponent from the file.",
          ].join("\n")
        ),
      }
    case "memo":
      return {
        title: `Memo — ${sources.facts.title || "Untitled matter"}`,
        body: wrap(
          "INTERNAL MEMORANDUM",
          [
            "Question presented: what the matter file supports.",
            "",
            "FACTS",
            facts,
            "",
            "DISCUSSION",
            grounds,
            "",
            "AUTHORITIES (pinned, with locators)",
            authorities,
            "",
            "This memorandum is for internal review. It is not a filing.",
          ].join("\n")
        ),
      }
  }
}

/** Instruction sent to the provider when one is configured and allowed. */
export function providerPrompt(familyId: DraftFamilyId, sources: GenerationSources): string {
  const allowed = [
    ...sources.citationPins.map((p) => `${p.citation} @ ${p.locator}`),
    ...sources.statutePins.map((p) => `section ${p.sectionNumber} @ ${p.locator}`),
  ]
  return [
    `Draft a Pakistani ${familyId.replaceAll("_", " ")} from the matter material only.`,
    "Cite only authorities listed below, each with its locator. Never invent a case, section or citation.",
    "If you need an authority that is not listed, write [REQUIRES VERIFICATION] next to the proposition and do not invent a citation.",
    "Do not file, send, email or transmit the draft. It is a working draft for human review.",
    "",
    "Allowed authorities:",
    allowed.length > 0 ? allowed.map((row) => `- ${row}`).join("\n") : "(none)",
    "",
    "Matter facts:",
    factsBlock(sources),
  ].join("\n")
}
