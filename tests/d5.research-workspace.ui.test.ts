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

import { ApiOutcome } from "@/app/practice/api-outcome"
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

  it("posts runResearchNote with openNote.nextRunNo when the shelf note advances", async () => {
    getFunction.mockImplementation(async (auth, path, params) => {
      if (path === "/api/d5/research/listResearchNotes") {
        return {
          ok: true,
          status: 200,
          body: {
            items: [
              {
                noteId: "note-adv",
                proposition: "Bail probe",
                nextRunNo: 2,
                citationsInForce: [],
                removed: [],
                proposalsCount: 0,
                alertsCount: 0,
                matterIds: [],
                classification: "confidential",
                status: "active",
                origin: "asked",
              },
            ],
          },
        }
      }
      if (path === "/api/d5/research/getResearchNote") {
        return {
          ok: true,
          status: 200,
          body: { note: { noteId: "note-adv", nextRunNo: 2, citationsInForce: [], removed: [] } },
        }
      }
      return { ok: true, status: 200, body: { items: [] } }
    })
    postFunction.mockResolvedValue({ ok: true, status: 200, body: { note: { noteId: "note-adv" }, added: 0 } })
    const mount = installDom()
    root = createRoot(mount)
    await act(async () => {
      root!.render(createElement(ResearchWorkspacePage))
    })
    const refresh = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Refresh")
    expect(refresh).toBeTruthy()
    await act(async () => {
      refresh!.click()
    })
    const shelfLink = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Bail probe")
    expect(shelfLink).toBeTruthy()
    await act(async () => {
      shelfLink!.click()
    })
    const runBtn = document.querySelector("[data-testid='research-run-note']") as HTMLButtonElement | null
    expect(runBtn).toBeTruthy()
    await act(async () => {
      runBtn!.click()
    })
    const runCall = postFunction.mock.calls.find((c) => c[1] === "/api/d5/research/runResearchNote")
    expect(runCall).toBeTruthy()
    expect(runCall?.[2]).toMatchObject({ noteId: "note-adv", runNo: 2 })
  })

  it("wires runResearchNote to openNote.nextRunNo in page source", () => {
    const source = readFileSync(resolve(__dirname, "../app/practice/research/page.tsx"), "utf8")
    expect(source).toMatch(/runNo\s*=\s*openNote\?\.nextRunNo/)
    expect(source).toContain('postFunction(auth, "/api/d5/research/runResearchNote"')
  })

  it("shows recorded outcomes (not missing_identifier) for clarify, search and subscribe on success", async () => {
    postFunction.mockImplementation(async (_auth, path) => {
      if (path === "/api/d5/research/clarifyProposition") {
        return {
          ok: true,
          status: 200,
          body: { proposition: "Whether bail applies?", reading: "Bail probe", mode: "both", asAtDate: null },
        }
      }
      if (path === "/api/d5/research/subscribeTopic") {
        return { ok: true, status: 200, body: { subscriptionId: "sub-ok", matterId: null, classification: "confidential" } }
      }
      return { ok: true, status: 200, body: { noteId: "n1" } }
    })
    getFunction.mockImplementation(async (_auth, path) => {
      if (path === "/api/d5/research/search") {
        return { ok: true, status: 200, body: { items: [] } }
      }
      if (path === "/api/d5/research/searchStatutes") {
        return { ok: false, status: 503, body: { error: { code: "library_unavailable" } } }
      }
      return { ok: true, status: 200, body: { items: [] } }
    })
    const mount = installDom()
    root = createRoot(mount)
    await act(async () => {
      root!.render(createElement(ResearchWorkspacePage))
    })
    const input = document.querySelector("[data-testid='research-question']") as HTMLInputElement
    const setNativeValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
    await act(async () => {
      setNativeValue?.call(input, "Whether bail applies?")
      input.dispatchEvent(new window.InputEvent("input", { bubbles: true }))
    })
    const clarifyForm = document.querySelector("form.flex.flex-col.gap-3") as HTMLFormElement
    await act(async () => {
      clarifyForm.requestSubmit()
    })
    const clarifyOutcome = document.querySelector('[data-testid="outcome-clarifyProposition"]')
    expect(clarifyOutcome?.getAttribute("data-outcome")).toBe("recorded")
    const searchOnly = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Search only")
    expect(searchOnly).toBeTruthy()
    await act(async () => {
      searchOnly!.click()
    })
    const searchOutcome = document.querySelector('[data-testid="outcome-search"]')
    expect(searchOutcome?.getAttribute("data-outcome")).toBe("recorded")
    const statuteOutcome = document.querySelector('[data-testid="outcome-searchStatutes"]')
    expect(statuteOutcome?.getAttribute("data-outcome")).toBe("failure")
    const subSection = createElement(ApiOutcome, {
      step: "subscribeTopic",
      status: 200,
      body: { subscriptionId: "sub-ok" },
      identifier: "sub-ok",
    })
    const subMount = installDom()
    const subRoot = createRoot(subMount)
    await act(async () => {
      subRoot.render(subSection)
    })
    expect(subMount.querySelector('[data-testid="outcome-subscribeTopic"]')?.getAttribute("data-outcome")).toBe("recorded")
    const source = readFileSync(resolve(__dirname, "../app/practice/research/page.tsx"), "utf8")
    expect(source).toContain("subscriptionIdOf(subscribeCall.body)")
    expect(source).toContain("clarifyMarker(clarifyCall.body)")
    expect(source).toContain("listMarker(searchCall.body)")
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