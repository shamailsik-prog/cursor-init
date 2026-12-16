/**
 * Module 22 viewer: rendered mutation locks. Search-hit targeting stays a pure unit.
 * Ops/adapter UUID rejection stays a source lock because the page does not parse ids.
 */
import { createElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { readFileSync } from "node:fs"
import { searchHitTarget } from "@/app/practice/statutes/search-hit"
import { pinIdOf, searchListMarker, sectionIdOf, statuteIdOf } from "@/app/practice/statutes/outcome-ids"

const OPS = "functions/src/d5/ops.ts"
const ADAPTER = "functions/src/d5/pgStatuteLibrary.ts"

vi.mock("@/app/practice/use-lawyer-auth", () => ({
  useLawyerAuth: () => ({
    auth: { idToken: "synthetic-token", firmId: "firm-a", uid: "uid-statutes" },
    ready: true,
    signedIn: true,
  }),
}))

vi.mock("@/app/practice/calls", () => ({
  getFunction: vi.fn(),
  postFunction: vi.fn(),
}))

import { getFunction, postFunction } from "@/app/practice/calls"

const getFn = getFunction as unknown as ReturnType<typeof vi.fn>
const postFn = postFunction as unknown as ReturnType<typeof vi.fn>

const STATUTE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const SECTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const PIN_ID = "pin-synthetic-1"
const SYNTHETIC_TEXT = "SYNTHETIC 2018-amended text of s.489-F (test fixture, not an official extract)."

const installed: string[] = []
let root: Root | null = null

function installDom(): HTMLElement {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
    url: "http://127.0.0.1/",
    pretendToBeVisual: true,
  })
  const { window } = dom
  const globals: Record<string, unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLSelectElement: window.HTMLSelectElement,
    Element: window.Element,
    Node: window.Node,
    DocumentFragment: window.DocumentFragment,
    SVGElement: window.SVGElement,
    getComputedStyle: window.getComputedStyle.bind(window),
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    installed.push(key)
  }
  return window.document.getElementById("root") as HTMLElement
}

function setNativeValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")
      : Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")
  proto?.set?.call(el, value)
  const tracked = el as { _valueTracker?: { setValue: (next: string) => void } }
  tracked._valueTracker?.setValue("")
  const propsKey = Object.keys(el).find((key) => key.startsWith("__reactProps$"))
  const props = propsKey
    ? (el as unknown as Record<string, { onChange?: (event: { target: typeof el; currentTarget: typeof el }) => void }>)[
        propsKey
      ]
    : undefined
  props?.onChange?.({ target: el, currentTarget: el })
}

function setTestId(id: string, value: string) {
  const el = document.querySelector(`[data-testid='${id}']`)
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLSelectElement)) throw new Error(`missing ${id}`)
  setNativeValue(el, value)
}

async function clickLabel(label: string) {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(label))
  if (!button) throw new Error(`missing ${label}`)
  await act(async () => {
    button.click()
  })
}

async function clickTestId(id: string) {
  const button = document.querySelector(`[data-testid='${id}']`)
  if (!(button instanceof HTMLButtonElement)) throw new Error(`missing ${id}`)
  await act(async () => {
    button.click()
  })
}

async function mount() {
  const rootEl = installDom()
  const { default: StatutesViewerPage } = await import("@/app/practice/statutes/page")
  root = createRoot(rootEl)
  await act(async () => {
    root!.render(createElement(StatutesViewerPage))
  })
  return root
}

describe("searchHitTarget (Codex 2: section hits open the provision)", () => {
  it("opens the section when sectionId is present, even if the act also has an id", () => {
    expect(
      searchHitTarget(
        { sectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", statute: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } },
        { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }
      )
    ).toEqual({ kind: "section", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })
  })

  it("does not treat a blank sectionId as a provision", () => {
    expect(searchHitTarget({ sectionId: "   " }, { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })).toEqual({
      kind: "act",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    })
  })

  it("returns null rather than inventing an id", () => {
    expect(searchHitTarget({ sectionId: "" }, {})).toBeNull()
  })
})

describe("outcome ids for judgeStep", () => {
  it("reads statute, section, pin and list identifiers from corpus bodies", () => {
    expect(statuteIdOf({ statute: { id: STATUTE_ID } })).toBe(STATUTE_ID)
    expect(sectionIdOf({ sectionId: SECTION_ID })).toBe(SECTION_ID)
    expect(pinIdOf({ pinId: PIN_ID })).toBe(PIN_ID)
    expect(searchListMarker({ items: [] })).toBe("list")
    expect(searchListMarker({ items: "no" })).toBeNull()
    expect(statuteIdOf({ statute: { id: "  " } })).toBeNull()
  })
})

describe("statutes viewer ops UUID lock", () => {
  it("rejects non-UUID section and statute ids before the library", () => {
    const ops = readFileSync(OPS, "utf8")
    const adapter = readFileSync(ADAPTER, "utf8")
    const pin = ops.slice(ops.indexOf("export const pinStatuteSectionOp"))
    expect(pin.indexOf("if (!matter || matter.firmId !== caller.firmId)")).toBeGreaterThan(-1)
    expect(pin.indexOf("if (!matter || matter.firmId !== caller.firmId)")).toBeLessThan(
      pin.indexOf("withLibrary((lib) => lib.getSection(sectionId))")
    )
    expect(pin).toContain("audit.committed()")
    expect(ops).toContain("if (typeof value !== \"string\" || !UUID.test(value)) throw badQuery()")
    expect(ops).toContain("if (typeof value !== \"string\" || !/^[1-9]\\d{0,8}$/.test(value)) throw badQuery()")
    expect(ops).toContain("const sectionId = parseUuid(data.sectionId)")
    expect(ops).toContain("const statuteId = parseUuid(data.statuteId)")
    expect(adapter).toContain("if (!UUID.test(statuteId)) return null")
    expect(adapter).toContain("if (!UUID.test(sectionId)) return null")
  })
})

describe("statutes viewer page (rendered)", () => {
  beforeEach(() => {
    getFn.mockReset()
    postFn.mockReset()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount()
      })
      root = null
    }
    vi.unstubAllGlobals()
    for (const key of installed.splice(0)) Reflect.deleteProperty(globalThis, key)
  })

  it("renders corpus Act names and headings, never a fabricated Pakistan Penal Code title", async () => {
    getFn.mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        items: [{ id: STATUTE_ID, name: "Synthetic Library Act 2099", shortName: "SLA 2099" }],
        nextCursor: null,
      },
    })
    await mount()
    await clickLabel("Search statutes")
    const results = document.querySelector("[data-testid='statutes-search-results']")
    expect(results?.textContent).toContain("SLA 2099")
    expect(document.body.textContent).not.toContain("Pakistan Penal Code")
    expect(document.body.textContent).not.toContain("PPC 1860")
    expect(document.body.textContent).not.toContain("Code of Criminal Procedure")
    expect(document.querySelector("[data-testid='outcome-searchStatutes']")?.getAttribute("data-outcome")).toBe("recorded")
  })

  it("opens a section search hit through openSection, not always openAct", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: {
            items: [
              {
                sectionId: SECTION_ID,
                sectionNumber: "489-F",
                statute: { id: STATUTE_ID, name: "Synthetic Penal Code 2099", shortName: "SPC 2099" },
              },
            ],
            nextCursor: null,
          },
        }
      }
      if (path.includes("getSection")) {
        return {
          ok: true,
          status: 200,
          body: {
            status: "ok",
            current: true,
            sectionId: SECTION_ID,
            sectionNumber: "489-F",
            version: { text: SYNTHETIC_TEXT },
            versions: [{ versionNo: 2, effectiveFrom: "2018-06-30", effectiveTo: null }],
          },
        }
      }
      throw new Error(path)
    })
    await mount()
    await clickLabel("Search statutes")
    const hit = document.querySelector("[data-testid='statutes-search-hit']")
    expect(hit?.getAttribute("data-open")).toBe("section")
    await clickTestId("statutes-search-hit")
    expect(getFn.mock.calls.some((call) => String(call[1]).includes("getSection") && (call[2] as { sectionId: string }).sectionId === SECTION_ID)).toBe(
      true
    )
    expect(getFn.mock.calls.some((call) => String(call[1]).includes("getStatute"))).toBe(false)
  })

  it("renders corpus text as text in a pre, not HTML", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: {
            items: [{ sectionId: SECTION_ID, sectionNumber: "489-F", statute: { id: STATUTE_ID, shortName: "SPC 2099" } }],
            nextCursor: null,
          },
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          status: "ok",
          current: true,
          sectionId: SECTION_ID,
          sectionNumber: "489-F",
          version: { text: "<script>alert(1)</script> SYNTHETIC" },
          versions: [],
        },
      }
    })
    await mount()
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    const pre = document.querySelector("[data-testid='statute-section-text'] pre")
    expect(pre?.tagName).toBe("PRE")
    expect(pre?.textContent).toBe("<script>alert(1)</script> SYNTHETIC")
    expect(pre?.innerHTML).toContain("&lt;script&gt;")
    expect(document.querySelector("script")).toBeNull()
  })

  it("shows Recorded for a successful pin and no failure banner on a successful read (MED-A)", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: {
            items: [{ sectionId: SECTION_ID, sectionNumber: "6", statute: { id: STATUTE_ID, shortName: "SPC 2099" } }],
            nextCursor: null,
          },
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          status: "ok",
          current: true,
          sectionId: SECTION_ID,
          sectionNumber: "6",
          version: { text: SYNTHETIC_TEXT },
          versions: [{ versionNo: 1, effectiveFrom: "2099-01-01", effectiveTo: null }],
        },
      }
    })
    postFn.mockResolvedValue({ ok: true, status: 200, body: { pinId: PIN_ID, sectionId: SECTION_ID, matterId: "matter-1" } })
    await mount()
    window.prompt = () => "matter-1"
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    const readOutcome = document.querySelector("[data-testid='outcome-getSection']")
    expect(readOutcome?.getAttribute("data-outcome")).toBe("recorded")
    expect(readOutcome?.textContent).toContain("Recorded")
    expect(readOutcome?.textContent).not.toContain("Failed")
    expect(readOutcome?.textContent).not.toContain("missing_identifier")
    expect(document.body.textContent).not.toContain("Failed · HTTP 200 · missing_identifier")
    await clickLabel("Pin to matter")
    const pinOutcome = document.querySelector("[data-testid='outcome-pinStatuteSection']")
    expect(pinOutcome?.getAttribute("data-outcome")).toBe("recorded")
    expect(pinOutcome?.textContent).toContain("Recorded")
    expect(pinOutcome?.textContent).not.toContain("Failed")
    expect(pinOutcome?.textContent).not.toContain("missing_identifier")
  })

  it("sends the jurisdiction filter on search", async () => {
    getFn.mockResolvedValue({ ok: true, status: 200, body: { items: [], nextCursor: null } })
    await mount()
    await act(async () => {
      setTestId("statutes-jurisdiction", "Punjab")
    })
    await clickLabel("Search statutes")
    expect(getFn).toHaveBeenCalledWith(
      expect.anything(),
      "/api/d5/library/searchStatutes",
      expect.objectContaining({ jurisdiction: "Punjab" })
    )
  })

  it("falls back to the section number when the tree node is untitled (M11)", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: { items: [{ id: STATUTE_ID, name: "Synthetic Library Act 2099", shortName: "SLA 2099" }], nextCursor: null },
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          statute: { id: STATUTE_ID, name: "Synthetic Library Act 2099", shortName: "SLA 2099" },
          tree: [
            {
              id: "node:act",
              parentId: null,
              kind: "section",
              label: "6",
              title: "6",
              sectionId: SECTION_ID,
            },
          ],
        },
      }
    })
    await mount()
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    const node = document.querySelector("[data-testid='statute-node-section']")
    expect(node?.textContent?.trim()).toBe("section 6")
    expect(node?.textContent).not.toMatch(/section\s+$/)
    expect(document.body.textContent).not.toContain("Pakistan Penal Code")
  })

  it("hides 'as at .' when the as-at date is empty", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: { items: [{ sectionId: SECTION_ID, sectionNumber: "6", statute: { id: STATUTE_ID, shortName: "SPC 2099" } }], nextCursor: null },
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          status: "ok",
          current: false,
          asAt: "",
          sectionId: SECTION_ID,
          sectionNumber: "6",
          version: { text: SYNTHETIC_TEXT },
          versions: [],
        },
      }
    })
    await mount()
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    expect(document.body.textContent).not.toContain("as at .")
    expect(document.body.textContent).toContain("Corpus version.")
  })

  it("does not show Recorded on a missing section read", async () => {
    getFn.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: {
            items: [{ sectionId: SECTION_ID, sectionNumber: "6", statute: { id: STATUTE_ID, shortName: "SPC 2099" } }],
            nextCursor: null,
          },
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          status: "missing",
          reason: "unusable_confidence",
          sectionId: SECTION_ID,
          sectionNumber: "6",
        },
      }
    })
    await mount()
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    const readOutcome = document.querySelector("[data-testid='outcome-getSection']")
    expect(readOutcome?.getAttribute("data-outcome")).toBe("missing")
    expect(readOutcome?.textContent).toContain("Missing · HTTP 200 · unusable_confidence")
    expect(readOutcome?.textContent).not.toContain("Recorded")
    expect(document.querySelector("[data-testid='statute-section-missing']")?.textContent).toContain("unusable_confidence")
    expect(document.querySelector("[data-testid='statute-section-text']")).toBeNull()
  })

  it("opens every same-number section under distinct free-text headings", async () => {
    const xx = "aa111111-aa11-4111-8111-111111111111"
    const xxi = "bb222222-bb22-4222-8222-222222222222"
    const prelim = "cc333333-cc33-4333-8333-333333333333"
    getFn.mockImplementation(async (_auth: unknown, path: string, data?: { sectionId?: string }) => {
      if (path.includes("searchStatutes")) {
        return {
          ok: true,
          status: 200,
          body: { items: [{ id: STATUTE_ID, name: "Synthetic Library Act 2099", shortName: "SLA 2099" }], nextCursor: null },
        }
      }
      if (path.includes("getStatute")) {
        return {
          ok: true,
          status: 200,
          body: {
            statute: { id: STATUTE_ID, name: "Synthetic Library Act 2099", shortName: "SLA 2099" },
            tree: [
              { id: "node:act", parentId: null, kind: "act", label: "SLA 2099", title: "SLA 2099" },
              { id: "node:xx", parentId: "node:act", kind: "chapter", label: "Order XX", title: "Order XX" },
              { id: "node:xxi", parentId: "node:act", kind: "chapter", label: "Order XXI", title: "Order XXI" },
              { id: "node:pre", parentId: "node:act", kind: "chapter", label: "Preliminary", title: "Preliminary" },
              { id: "node:s-xx", parentId: "node:xx", kind: "section", label: "6", title: "6", sectionId: xx },
              { id: "node:s-xxi", parentId: "node:xxi", kind: "section", label: "6", title: "6", sectionId: xxi },
              { id: "node:s-pre", parentId: "node:pre", kind: "section", label: "6", title: "6", sectionId: prelim },
            ],
          },
        }
      }
      if (path.includes("getSection")) {
        return {
          ok: true,
          status: 200,
          body: {
            status: "ok",
            current: true,
            sectionId: data?.sectionId,
            sectionNumber: "6",
            version: { text: SYNTHETIC_TEXT },
            versions: [],
          },
        }
      }
      throw new Error(path)
    })
    await mount()
    await clickLabel("Search statutes")
    await clickTestId("statutes-search-hit")
    const nodes = [...document.querySelectorAll("[data-testid='statute-node-section']")]
    expect(nodes).toHaveLength(3)
    for (const node of nodes) {
      await act(async () => {
        ;(node as HTMLButtonElement).click()
      })
    }
    const opened = getFn.mock.calls
      .filter((call) => String(call[1]).includes("getSection"))
      .map((call) => (call[2] as { sectionId: string }).sectionId)
    expect(opened).toEqual([xx, xxi, prelim])
  })
})
