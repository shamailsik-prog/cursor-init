/**
 * Module 18 research workspace: rendered controls and API step markers.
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

vi.mock("@/app/practice/use-lawyer-auth", () => ({
  useLawyerAuth: () => ({
    auth: { idToken: "synthetic-token", firmId: "firm-a", uid: "uid-research" },
    ready: true,
    signedIn: true,
  }),
}))

vi.mock("@/app/practice/calls", () => ({
  getFunction,
  postFunction,
}))

import ResearchWorkspacePage from "@/app/practice/research/page"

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

describe("research workspace page", () => {
  beforeEach(() => {
    postFunction.mockReset()
    getFunction.mockReset()
    getFunction.mockResolvedValue({ ok: true, status: 200, body: { items: [] } })
    postFunction.mockResolvedValue({ ok: true, status: 200, body: { subscriptionId: "sub-1" } })
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    for (const key of installed) {
      Reflect.deleteProperty(globalThis, key)
    }
    installed.length = 0
  })

  it("renders clarify, shelf and research API step hooks", async () => {
    const mount = installDom()
    root = createRoot(mount)
    await act(async () => {
      root!.render(createElement(ResearchWorkspacePage))
    })
    expect(document.querySelector("[data-testid='research-question']")).toBeTruthy()
    expect(document.querySelector("[data-testid='research-clarify']")).toBeTruthy()
    expect(document.querySelector("[data-testid='research-mode']")).toBeTruthy()
    const source = readFileSync(resolve(__dirname, "../app/practice/research/page.tsx"), "utf8")
    expect(source).toContain("/api/d5/research/clarifyProposition")
    expect(source).toContain("/api/d5/research/search")
    expect(source).toContain("/api/d5/research/listResearchNotes")
    expect(source).toContain("nextRunNo")
    expect(source).toContain("openNote?.nextRunNo")
    expect(source).toContain('data-testid="research-statute-results"')
    expect(source).toContain("yearEnacted")
    expect(source).toContain("currentTitle")
    expect(source).toContain("/api/d5/research/subscribeTopic")
    expect(source).toContain('data-testid="research-subscribe"')
    expect(source).toContain('"research-shelf"')
  })

  it("wires runResearchNote to openNote.nextRunNo in page source", () => {
    const source = readFileSync(resolve(__dirname, "../app/practice/research/page.tsx"), "utf8")
    expect(source).toMatch(/runNo\s*=\s*openNote\?\.nextRunNo/)
    expect(source).toContain('postFunction(auth, "/api/d5/research/runResearchNote"')
  })

  it("subscribe control is on the workspace surface", async () => {
    const mount = installDom()
    root = createRoot(mount)
    await act(async () => {
      root!.render(createElement(ResearchWorkspacePage))
    })
    expect(document.querySelector("[data-testid='research-subscribe-form']")).toBeTruthy()
    expect(document.querySelector("[data-testid='research-subscribe-topic']")).toBeTruthy()
    expect(document.querySelector("[data-testid='research-subscribe']")).toBeTruthy()
  })
})