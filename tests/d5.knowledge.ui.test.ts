/**
 * Module 16 knowledge screen: rendered controls and API step markers.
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

vi.mock("@/app/practice/use-lawyer-auth", () => ({
  useLawyerAuth: () => ({
    auth: { idToken: "synthetic-token", firmId: "firm-a", uid: "uid-knowledge" },
    ready: true,
    signedIn: true,
  }),
}))

vi.mock("@/app/practice/calls", () => ({
  getFunction,
  postFunction,
}))

import KnowledgePage from "@/app/practice/knowledge/page"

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

describe("knowledge page", () => {
  beforeEach(() => {
    postFunction.mockReset()
    getFunction.mockReset()
    getFunction.mockResolvedValue({ ok: true, status: 200, body: { items: [] } })
    postFunction.mockResolvedValue({
      ok: true,
      status: 200,
      body: { sourceId: "kns-1", chunkCount: 1, status: "ready", classification: "internal" },
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    for (const key of installed) {
      Reflect.deleteProperty(globalThis, key)
    }
    installed.length = 0
  })

  it("renders inject, list, rebuild, status and search controls", async () => {
    const mount = installDom()
    root = createRoot(mount)
    await act(async () => {
      root!.render(createElement(KnowledgePage))
    })
    expect(document.querySelector("[data-testid='knowledge-heading']")?.textContent).toBe("Knowledge")
    expect(document.querySelector("[data-testid='knowledge-unverified-banner']")?.textContent).toContain("UNVERIFIED")
    expect(document.querySelector("[data-testid='knowledge-title']")).toBeTruthy()
    expect(document.querySelector("[data-testid='knowledge-inject']")).toBeTruthy()
    expect(document.querySelector("[data-testid='knowledge-list']")).toBeTruthy()
    expect(document.querySelector("[data-testid='knowledge-reindex']")).toBeTruthy()
    expect(document.querySelector("[data-testid='knowledge-status']")).toBeTruthy()
    expect(document.querySelector("[data-testid='knowledge-search']")).toBeTruthy()
    const source = readFileSync(resolve(__dirname, "../app/practice/knowledge/page.tsx"), "utf8")
    expect(source).toContain("/api/d5/knowledge/injectSource")
    expect(source).toContain("/api/d5/knowledge/reindexKnowledge")
    expect(source).toContain("/api/d5/knowledge/listSources")
    expect(source).toContain("/api/d5/knowledge/getInjectionStatus")
    expect(source).toContain("/api/d5/knowledge/searchKnowledge")
    expect(source).not.toContain("http://")
    expect(source).not.toContain("fetch(")
  })
})
