/**
 * The D5-2 statutes library: production reads the Annex A corpus as `corpus_reader`. Tests may
 * inject a store; production never falls back to fixture text.
 */
import { readCorpusReaderConfig } from "../d4/corpusReaderConfig"
import { PgStatuteLibrary } from "./pgStatuteLibrary"
import type { StatuteLibrary } from "./types"
import { StatuteLibraryUnavailableError } from "./unavailable"

export type { StatuteLibrary } from "./types"
export { StatuteLibraryUnavailableError, STATUTE_LIBRARY_UNAVAILABLE_REASONS } from "./unavailable"
export type { StatuteLibraryUnavailableReason } from "./unavailable"

const stores = new Map<string, PgStatuteLibrary>()
let testStore: StatuteLibrary | null = null

export function setStatuteLibraryForTests(store: StatuteLibrary | null): void {
  testStore = store
}

export function resetStatuteLibraryForTests(): void {
  testStore = null
  for (const store of stores.values()) void store.end()
  stores.clear()
}

function envRecord(): Record<string, string | undefined> {
  const libraryUrl = process.env.SIKANDER_CORPUS_LIBRARY_READER_URL
  return {
    SIKANDER_CORPUS_READER_URL: libraryUrl && libraryUrl.trim() !== "" ? libraryUrl : process.env.SIKANDER_CORPUS_READER_URL,
    SIKANDER_CORPUS_MAX_STALENESS_HOURS: process.env.SIKANDER_CORPUS_MAX_STALENESS_HOURS,
    SIKANDER_CORPUS_READER_CA: process.env.SIKANDER_CORPUS_READER_CA,
  }
}

export function getStatuteLibrary(): StatuteLibrary {
  if (testStore) return testStore
  const parsed = readCorpusReaderConfig(envRecord())
  if (!parsed.ok) throw new StatuteLibraryUnavailableError(parsed.reason === "missing" ? "missing_config" : parsed.reason === "invalid_url" || parsed.reason === "invalid_staleness" || parsed.reason === "invalid_ca" ? "missing_config" : "tls")
  const existing = stores.get(parsed.config.key)
  if (existing) return existing
  const created = new PgStatuteLibrary(parsed.config)
  stores.set(parsed.config.key, created)
  return created
}
