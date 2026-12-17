import { afterEach, describe, expect, it } from "vitest"
import { getStatuteLibrary, resetStatuteLibraryForTests, StatuteLibraryUnavailableError } from "@/functions/src/d5/statuteLibrary"

const KEYS = ["SIKANDER_CORPUS_READER_URL", "SIKANDER_CORPUS_LIBRARY_READER_URL", "SIKANDER_CORPUS_MAX_STALENESS_HOURS", "SIKANDER_CORPUS_READER_CA"] as const

afterEach(() => {
  resetStatuteLibraryForTests()
  for (const key of KEYS) delete process.env[key]
})

describe("getStatuteLibrary configuration", () => {
  it("fails closed with missing_config when no corpus reader URL is set", () => {
    resetStatuteLibraryForTests()
    for (const key of KEYS) delete process.env[key]
    expect(() => getStatuteLibrary()).toThrow(StatuteLibraryUnavailableError)
    try {
      getStatuteLibrary()
    } catch (err) {
      expect(err).toMatchObject({ reason: "missing_config" })
    }
  })
})
