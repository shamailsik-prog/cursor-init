import { describe, expect, it } from "vitest"
import { DIFF_TOKEN_CAP, diffStatuteText, tokenizeStatuteText } from "@/functions/src/d5/statuteDiff"

describe("diffStatuteText", () => {
  // Synthetic fixture only — not an official PPC extract.
  it("marks the inserted amending words and keeps the rest", () => {
    const before = "SYNTHETIC whoever issues a cheque (test fixture, not an official extract)."
    const after = "SYNTHETIC whoever dishonestly issues a cheque (test fixture, not an official extract)."
    const ops = diffStatuteText(before, after)
    expect(ops.some((op) => op.type === "add" && op.text.includes("dishonestly"))).toBe(true)
    expect(ops.filter((op) => op.type === "del")).toEqual([])
    expect(ops.filter((op) => op.type === "eq").map((op) => op.text).join("")).toContain("whoever")
    expect(ops.filter((op) => op.type === "eq").map((op) => op.text).join("")).toContain("issues a cheque")
  })

  it("returns equal when the corpus versions are identical", () => {
    expect(diffStatuteText("same text", "same text")).toEqual([{ type: "eq", text: "same text" }])
    expect(diffStatuteText("", "")).toEqual([])
  })

  it("treats a full replacement as delete then add", () => {
    expect(diffStatuteText("alpha", "beta")).toEqual([
      { type: "del", text: "alpha" },
      { type: "add", text: "beta" },
    ])
  })

  it("falls back to a whole-string diff past the token cap, still without inventing text", () => {
    const before = `${"word ".repeat(DIFF_TOKEN_CAP + 10)}end`
    const after = `${"word ".repeat(DIFF_TOKEN_CAP + 10)}stop`
    const ops = diffStatuteText(before, after)
    expect(ops.map((op) => op.type).sort()).toEqual(["add", "del"])
    expect(ops.find((op) => op.type === "del")?.text).toBe(before)
    expect(ops.find((op) => op.type === "add")?.text).toBe(after)
  })
})

describe("tokenizeStatuteText", () => {
  it("keeps punctuation attached as its own tokens so a comma change is visible", () => {
    expect(tokenizeStatuteText("one, two")).toEqual(["one", ",", " ", "two"])
  })
})
