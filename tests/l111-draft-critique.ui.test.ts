/**
 * L11.1 draft critique screen: rendered controls and API step markers.
 */
import { createElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: import("react").ReactNode }) =>
    createElement("a", { href }, children),
}))

vi.mock("@/app/practice/use-lawyer-auth", () => ({
  useLawyerAuth: () => ({
    auth: { idToken: "synthetic-token", firmId: "firm-a", uid: "uid-critique" },
    ready: true,
    signedIn: true,
  }),
}))

vi.mock("@/app/practice/calls", () => ({
  getFunction: vi.fn(),
  postFunction: vi.fn(),
}))

import DraftCritiquePage from "@/app/practice/draft-critique/page"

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
    HTMLSelectElement: window.HTMLSelectElement,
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

describe("draft critique page", () => {
  beforeEach(() => {
    const host = installDom()
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    root = null
  })

  it("renders the advisory heading and critique controls", () => {
    act(() => {
      root?.render(createElement(DraftCritiquePage))
    })
    expect(document.querySelector("[data-testid='draft-critique-heading']")?.textContent).toBe("Draft critique")
    expect(document.querySelector("[data-testid='draft-critique-advisory']")?.textContent).toContain("Advisory only")
    expect(document.querySelector("[data-testid='draft-critique-matter']")).toBeTruthy()
    expect(document.querySelector("[data-testid='draft-critique-run']")).toBeTruthy()
    expect(document.querySelector("[data-testid='draft-critique-kind']")).toBeTruthy()
    const source = readFileSync(resolve(__dirname, "../app/practice/draft-critique/page.tsx"), "utf8")
    expect(source).toContain("/api/d4/draft-critique/listCritiqueInputs")
    expect(source).toContain("/api/d4/draft-critique/reviewDraft")
    expect(source).toContain("/api/d4/draft-critique/getDraftCritique")
    expect(source).toContain("/api/d4/draft-critique/resolveCritiqueSuggestion")
    expect(source).toContain("/api/d4/draft-critique/exportCritique")
    const layout = readFileSync(resolve(__dirname, "../app/practice/layout.tsx"), "utf8")
    expect(layout).toContain("/practice/draft-critique")
    expect(layout).toContain("Law library")
    expect(layout).toContain("Statutes")
    expect(layout).toContain("Citation viewer")
    expect(layout).toContain("Knowledge")
    expect(layout).toContain("Style profile")
  })
})
