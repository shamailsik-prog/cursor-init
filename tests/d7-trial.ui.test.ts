/**
 * D7 trial brief screen: rendered controls and API step markers.
 */
import { createElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const { postFunction, getFunction } = vi.hoisted(() => ({
  postFunction: vi.fn(),
  getFunction: vi.fn(),
}))

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: import("react").ReactNode }) =>
    createElement("a", { href }, children),
}))

vi.mock("next/navigation", () => ({
  useParams: () => ({ matterId: "matter-trial" }),
}))

const trialAuth = { idToken: "synthetic-token", firmId: "firm-a", uid: "uid-trial" }

vi.mock("@/app/practice/use-lawyer-auth", () => ({
  useLawyerAuth: () => ({
    auth: trialAuth,
    ready: true,
    signedIn: true,
  }),
}))

vi.mock("@/app/practice/calls", () => ({
  getFunction,
  postFunction,
}))

import TrialBriefPage from "@/app/practice/matters/[matterId]/trial/page"

let root: Root | null = null
const installed: string[] = []

function installDom(): HTMLElement {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
    url: "http://127.0.0.1/",
    pretendToBeVisual: true,
  })
  const { window } = dom
  const globals: Record<string, unknown> = {
    window,
    self: window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Element: window.Element,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    installed.push(key)
  }
  return window.document.getElementById("root") as HTMLElement
}

describe("D7 trial brief screen", () => {
  beforeEach(() => {
    getFunction.mockReset()
    postFunction.mockReset()
    getFunction.mockImplementation(async (_auth: unknown, path: string) => {
      if (path.includes("listTrialSources")) {
        return {
          ok: true,
          status: 200,
          body: {
            items: [{ kind: "document", id: "doc-1", title: "Synthetic plaint", classification: "internal", needsTranscription: false, unread: false }],
          },
        }
      }
      return { ok: false, status: 404, body: { error: { code: "not_found" } } }
    })
    postFunction.mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        status: "fresh",
        classification: "internal",
        chronology: [{ date: "2024-01-10", event: "Plaint filed", sourceRef: { citation: "Synthetic plaint (document doc-1, line 1, page unknown)" } }],
        undated: [],
        orders: [],
        unread: [],
        overview: {
          caseOverview: "Selected sources begin with Synthetic plaint.",
          originOfControversy: "Plaint filed",
          chronologicalNarrative: "2024-01-10: Plaint filed",
          currentStage: "Needs lawyer input.",
          strongPoints: [],
          weakPoints: [],
          assessmentAndNextSteps: "Qualitative assessment needs lawyer input. No confidence percentage is given.",
        },
      },
    })
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    root = null
    for (const key of installed) {
      Reflect.deleteProperty(globalThis, key)
    }
    installed.length = 0
  })

  it("lists sources, builds a brief, and keeps existing matter nav labels", async () => {
    const host = installDom()
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(TrialBriefPage))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector("[data-testid='trial-heading']")?.textContent).toBe("Trial brief")
    expect(host.textContent).toContain("Synthetic plaint")
    const nav = readFileSync(resolve(__dirname, "../app/practice/matter-nav.tsx"), "utf8")
    expect(nav).toContain("Trial brief")
    expect(nav).toContain("Vault")
    expect(nav).toContain("Contract Maker")
    expect(nav).toContain("Index")
    const box = host.querySelector("[data-testid='trial-select-doc-1']") as HTMLInputElement
    await act(async () => {
      box.click()
    })
    const build = host.querySelector("[data-testid='trial-ingest']") as HTMLButtonElement
    await act(async () => {
      build.click()
    })
    expect(postFunction).toHaveBeenCalledWith(
      expect.anything(),
      "/api/d7/trial/ingestTrialFile",
      expect.objectContaining({ matterId: "matter-trial" })
    )
    expect(host.querySelector("[data-testid='trial-assessment']")?.textContent).toContain("No confidence percentage")
  })
})
