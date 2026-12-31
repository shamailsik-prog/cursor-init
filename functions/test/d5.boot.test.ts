import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const LAYER_FLAGS = ["CORE_ENABLED", "LEGACY_GOVERNANCE_CHAINS", "L17_2_ENABLED"]

const D5_LIBRARY_ROUTES = [
  "GET /api/d5/library/browseLibrary general",
  "GET /api/d5/library/getRelatedJudgments general",
  "POST /api/d5/library/bookmarkAuthority general",
  "GET /api/d5/library/diffSectionVersions general",
  "GET /api/d5/library/getAmendments general",
  "GET /api/d5/library/getCitation general",
  "GET /api/d5/library/getLandmarks general",
  "GET /api/d5/library/getSection general",
  "GET /api/d5/library/getStatute general",
  "GET /api/d5/library/getTreatment general",
  "GET /api/d5/library/listCitationPins general",
  "GET /api/d5/library/searchCitations general",
  "GET /api/d5/library/searchStatutes general",
  "POST /api/d5/library/pinCitation general",
  "POST /api/d5/library/pinStatuteSection general",
]

const D5_RESEARCH_ROUTES = [
  "GET /api/d5/research/search general",
  "GET /api/d5/research/searchStatutes general",
  "GET /api/d5/research/getResearchNote general",
  "GET /api/d5/research/listResearchNotes general",
  "GET /api/d5/research/listResearchNoteVersions general",
  "POST /api/d5/research/saveResearchSession general",
  "POST /api/d5/research/subscribeTopic general",
  "POST /api/d5/research/clarifyProposition general",
  "POST /api/d5/research/createResearchNote general",
  "POST /api/d5/research/runResearchNote general",
]

const D5_ARGUMENT_ROUTES = [
  "POST /api/d5/arguments/generateArguments general",
  "POST /api/d5/arguments/generateCounter general",
  "POST /api/d5/arguments/generateRebuttal general",
  "POST /api/d5/arguments/updateArgumentPoint general",
  "GET /api/d5/arguments/getArgumentSet general",
  "GET /api/d5/arguments/listArgumentSets general",
  "GET /api/d5/arguments/listArgumentSetVersions general",
  "POST /api/d5/arguments/exportArgumentSet general",
]
const D5_KNOWLEDGE_ROUTES = [
  "POST /api/d5/knowledge/injectSource general",
  "POST /api/d5/knowledge/reindexKnowledge general",
  "GET /api/d5/knowledge/listSources general",
  "GET /api/d5/knowledge/getInjectionStatus general",
  "GET /api/d5/knowledge/searchKnowledge general",
]
const D5_COMPENDIUM_ROUTES = [
  "POST /api/d5/compendium/generateCompendium general",
  "GET /api/d5/compendium/getCompendium general",
  "GET /api/d5/compendium/listCompendiumVersions general",
  "GET /api/d5/compendium/exportCompendium general",
]
const D5_INTERNAL_DISCOVERY_ROUTES = [
  "GET /api/d5/internal-discovery/searchInternal general",
  "GET /api/d5/internal-discovery/getSimilarMatters general",
  "POST /api/d5/internal-discovery/reuseArtifact general",
]
const D5_UNREPORTED_ROUTES = [
  "POST /api/d5/unreported/extractJudgmentMeta general",
  "POST /api/d5/unreported/uploadUnreported general",
  "GET /api/d5/unreported/getUnreported general",
  "GET /api/d5/unreported/searchWithSourceFilter general",
  "POST /api/d5/unreported/exportUnreportedCitation general",
]
const D5_ARGUMENT_STRATEGY_ROUTES = [
  "GET /api/d5/argument-strategy/listStrategyInputs general",
  "POST /api/d5/argument-strategy/buildStrategy general",
  "POST /api/d5/argument-strategy/exportStrategy general",
]

describe("D5 library boot", () => {
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const f of LAYER_FLAGS) {
      saved[f] = process.env[`SIKANDER_FLAG_${f}`]
      process.env[`SIKANDER_FLAG_${f}`] = "false"
    }
  })
  afterEach(() => {
    for (const f of LAYER_FLAGS) {
      if (saved[f] === undefined) delete process.env[`SIKANDER_FLAG_${f}`]
      else process.env[`SIKANDER_FLAG_${f}`] = saved[f]
    }
  })

  it("serves the library routes with every layer flag off, each kind general", async () => {
    vi.resetModules()
    const { ROUTES, createRouter } = await import("../src/http/router")
    expect(() => createRouter(ROUTES)).not.toThrow()
    const d5 = ROUTES.filter((r) => r.path.startsWith("/api/d5/")).map((r) => `${r.method} ${r.path} ${r.kind}`)
    expect(d5.sort()).toEqual(
      [
        ...D5_LIBRARY_ROUTES,
        ...D5_RESEARCH_ROUTES,
        ...D5_ARGUMENT_ROUTES,
        ...D5_KNOWLEDGE_ROUTES,
        ...D5_COMPENDIUM_ROUTES,
        ...D5_INTERNAL_DISCOVERY_ROUTES,
        ...D5_UNREPORTED_ROUTES,
        ...D5_ARGUMENT_STRATEGY_ROUTES,
      ].sort()
    )
  })
})