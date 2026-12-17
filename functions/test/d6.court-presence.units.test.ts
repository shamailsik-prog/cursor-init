import { describe, expect, it } from "vitest"
import { courtRowLimit } from "../src/d6/courtPresence/ops"

describe("court row limit seam", () => {
  it("R12: the seam applies only in the emulator", () => {
    expect(courtRowLimit({ nodeEnv: "production", emulatorHost: "127.0.0.1:8080" }, 2)).toBe(500)
    expect(courtRowLimit({ nodeEnv: "test", emulatorHost: undefined }, 2)).toBe(500)
    expect(courtRowLimit({ nodeEnv: "test", emulatorHost: "" }, 2)).toBe(500)
    expect(courtRowLimit({ nodeEnv: "test", emulatorHost: "127.0.0.1:8080" }, 2)).toBe(2)
    expect(courtRowLimit({ nodeEnv: "test", emulatorHost: "127.0.0.1:8080" }, 0)).toBe(500)
    expect(courtRowLimit({ nodeEnv: "test", emulatorHost: "127.0.0.1:8080" }, 1.5)).toBe(500)
  })
})
