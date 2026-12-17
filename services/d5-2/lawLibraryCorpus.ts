import type { SpineStore } from "@/platform/spine/store"
import { readCorpusReaderConfig } from "@/functions/src/d4/corpusReaderConfig"
import { CorpusUnavailableError, type CorpusUnavailableReason } from "@/services/d5-1/corpusUnavailable"
import { memoryLawLibrarySource, type LawLibrarySource } from "@/services/d5-2/lawLibrary"
import { noteCorpusUnavailable, UNAVAILABLE_LOG_EVENT } from "@/services/d5-1/researchCorpus"

export const LAW_LIBRARY_SOURCE_ENV = "SIKANDER_LAW_LIBRARY_CORPUS"
/** The NOLOGIN role 001 creates; the library login must be a member of corpus_reader only. */
export const LIBRARY_READER_ROLE = "corpus_reader"

const HOSTED_RUNTIME_MARKERS = ["K_SERVICE", "VERCEL", "VERCEL_ENV", "FUNCTION_TARGET", "FIREBASE_CONFIG", "GAE_SERVICE"] as const

function hostedRuntime(env: Record<string, string | undefined>): boolean {
  return HOSTED_RUNTIME_MARKERS.some((name) => (env[name] ?? "") !== "")
}

function refusing(reason: CorpusUnavailableReason): LawLibrarySource {
  return {
    async browse() {
      throw new CorpusUnavailableError(reason)
    },
    async relatedJudgments() {
      throw new CorpusUnavailableError(reason)
    },
    async sectionExists() {
      throw new CorpusUnavailableError(reason)
    },
    async resolveBookmarkAuthority() {
      throw new CorpusUnavailableError(reason)
    },
  }
}

function logged(source: LawLibrarySource): LawLibrarySource {
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof CorpusUnavailableError && noteCorpusUnavailable(err.reason)) {
        console.warn(UNAVAILABLE_LOG_EVENT, { reason: err.reason })
      }
      throw err
    }
  }
  return {
    browse: (q, c) => wrap(() => source.browse(q, c)),
    relatedJudgments: (q, c) => wrap(() => source.relatedJudgments(q, c)),
    sectionExists: (id) => wrap(() => source.sectionExists(id)),
    resolveBookmarkAuthority: (ref, c) => wrap(() => source.resolveBookmarkAuthority(ref, c)),
  }
}

type PgSource = LawLibrarySource & { end(): Promise<void> }
let pgSource: { key: string; source: Promise<PgSource> } | null = null

function postgresSource(config: import("@/functions/src/d4/corpusReaderConfig").CorpusReaderConfig): LawLibrarySource {
  if (pgSource?.key !== config.key) {
    const previous = pgSource
    pgSource = {
      key: config.key,
      source: import("@/platform/corpus/pgLawLibraryCorpus").then((mod) => new mod.PgLawLibraryCorpus(config)),
    }
    if (previous) void previous.source.then((s) => s.end()).catch(() => undefined)
  }
  const current = pgSource.source
  return logged({
    browse: async (q, c) => (await current).browse(q, c),
    relatedJudgments: async (q, c) => (await current).relatedJudgments(q, c),
    sectionExists: async (id) => (await current).sectionExists(id),
    resolveBookmarkAuthority: async (ref, c) => (await current).resolveBookmarkAuthority(ref, c),
  })
}

export function activeLawLibrarySource(store: SpineStore, env: Record<string, string | undefined> = process.env): LawLibrarySource {
  const selected = (env[LAW_LIBRARY_SOURCE_ENV] ?? "").trim().toLowerCase()
  if (selected === "memory") {
    const local = env.NODE_ENV === "development" || env.NODE_ENV === "test"
    const emulatorHarness = (env.FIRESTORE_EMULATOR_HOST ?? "") !== ""
    return local && (emulatorHarness || !hostedRuntime(env)) ? memoryLawLibrarySource(store) : refusing("misconfigured")
  }
  if (selected !== "" && selected !== "postgres") return refusing("misconfigured")
  const configured = readCorpusReaderConfig(
    {
      SIKANDER_CORPUS_READER_URL: env.SIKANDER_CORPUS_READER_URL,
      SIKANDER_CORPUS_READER_CA: env.SIKANDER_CORPUS_READER_CA,
      SIKANDER_CORPUS_MAX_STALENESS_HOURS: env.SIKANDER_CORPUS_MAX_STALENESS_HOURS,
    },
    env.NODE_ENV === "production"
  )
  if (!configured.ok) return refusing(configured.reason === "missing" ? "not_configured" : "misconfigured")
  return postgresSource(configured.config)
}

export async function resetLawLibrarySourceForTests(): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("resetLawLibrarySourceForTests is test-only")
  const previous = pgSource
  pgSource = null
  if (previous) await (await previous.source.catch(() => null))?.end()
}