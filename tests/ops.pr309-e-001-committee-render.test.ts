/**
 * PR309-E-001: a 200 from Committee Brain on '/' must render and leave the
 * console mounted. The Functions body is blocked/reason/classification/usage.
 * It has no `outbound`. Reading `outbound.body` throws and unmounts the page.
 *
 * Synthetic data. Fetch is stubbed. Provider keys are cleared. This file does
 * not set SIKANDER_AUTH_MODE.
 */
import { createElement } from "react"
import { act } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { getCourts, getDocumentTypes, getFixtures } from "@/lib/foundation-data"

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string
    children: import("react").ReactNode
  }) => createElement("a", { href }, children),
}))

vi.mock("@/app/console-auth-provider", () => ({
  useConsoleAuth: () => ({
    idToken: "synthetic-console-token",
    firmId: "firm-synthetic",
    user: null,
    loading: false,
    error: null,
    signIn: async () => undefined,
    signOutUser: async () => undefined,
    setFirmId: () => undefined,
  }),
}))

const FUNCTIONS_BODY = {
  blocked: true,
  reason: "budget_not_set",
  classification: "internal",
  usage: { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 },
}

const savedEnv = {
  SIKANDER_AUTH_MODE: process.env.SIKANDER_AUTH_MODE,
  keys: Object.fromEntries(PROVIDER_KEY_ENV_NAMES.map((name) => [name, process.env[name]])),
}

function clearProviderKeysAndInsecureDev(): void {
  delete process.env.SIKANDER_AUTH_MODE
  for (const name of PROVIDER_KEY_ENV_NAMES) delete process.env[name]
}

function restoreEnv(): void {
  if (savedEnv.SIKANDER_AUTH_MODE === undefined) delete process.env.SIKANDER_AUTH_MODE
  else process.env.SIKANDER_AUTH_MODE = savedEnv.SIKANDER_AUTH_MODE
  for (const name of PROVIDER_KEY_ENV_NAMES) {
    const value = savedEnv.keys[name]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

const installedDomKeys: string[] = []

function installDom(): JSDOM {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
    url: "http://127.0.0.1/",
    pretendToBeVisual: true,
  })
  const { window } = dom
  const globals = {
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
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
    installedDomKeys.push(key)
  }
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList
  }
  return dom
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
  proto?.set?.call(input, value)
  input.dispatchEvent(new window.InputEvent("input", { bubbles: true }))
  input.dispatchEvent(new window.Event("change", { bubbles: true }))
}

describe("PR309-E-001 home Committee Brain renders a Functions 200", () => {
  beforeEach(() => {
    clearProviderKeysAndInsecureDev()
    vi.stubEnv("NODE_ENV", "test")
    vi.stubEnv("SIKANDER_FUNCTIONS_API_BASE_URL", "http://127.0.0.1:9")
    vi.stubEnv("NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL", "")
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    restoreEnv()
    await new Promise((resolve) => setTimeout(resolve, 20))
    for (const key of installedDomKeys.splice(0)) {
      Reflect.deleteProperty(globalThis, key)
    }
  })

  it("keeps '/' mounted and shows the Functions body after a successful call", async () => {
    installDom()
    const errors: unknown[] = []
    window.addEventListener("error", (event) => {
      errors.push(event.error ?? event.message)
    })
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/api/platform/brain/committeeBrain")) {
        return new Response(JSON.stringify(FUNCTIONS_BODY), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ error: "not_used" }), { status: 404 })
    })
    vi.stubGlobal("fetch", fetchImpl)

    const { createRoot } = await import("react-dom/client")
    const { FoundationConsole } = await import("@/app/foundation-console")
    const root = createRoot(document.getElementById("root")!)
    await act(async () => {
      root.render(
        createElement(FoundationConsole, {
          courts: getCourts(),
          fixtures: getFixtures(),
          types: getDocumentTypes(),
        })
      )
    })

    expect(document.body.textContent).toContain("SIKANDER AI")

    const tab = [...document.querySelectorAll("button, [role='tab']")].find((node) =>
      node.textContent?.includes("Committee Brain")
    )
    expect(tab, "Committee Brain tab").toBeTruthy()
    await act(async () => {
      tab!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })

    const matter = document.getElementById("committee-brain-matter")
    expect(matter, "matter input").toBeInstanceOf(HTMLInputElement)
    await act(async () => {
      setInputValue(matter as HTMLInputElement, "matter-chosen")
    })

    const call = [...document.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("Call Committee Brain")
    )
    expect(call, "call button").toBeTruthy()
    await act(async () => {
      call!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })

    expect(fetchImpl).toHaveBeenCalled()
    expect(document.body.textContent).toContain("SIKANDER AI")
    expect(document.body.textContent).toContain("budget_not_set")
    expect(document.body.textContent).toContain("Classification: internal")
    expect(document.body.textContent).toContain("Usage: 0 in / 0 out / 0 micro-USD")
    expect(errors, errors.map(String).join("\n")).toEqual([])
    root.unmount()
  })

  it("a body with no known fields, and one with a partial outbound, still render", async () => {
    const { CommitteeBrainResultPanel } = await import("@/app/committee-brain-matter-field")
    const shapes: unknown[] = [
      null,
      "not-an-object",
      [],
      {},
      { blocked: false },
      { blocked: true, outbound: null },
      { blocked: true, outbound: { metadata: null } },
      { outbound: { body: "masked text", metadata: { classification: "public", purpose: "summarise" } } },
    ]
    for (const shape of shapes) {
      const html = renderToStaticMarkup(createElement(CommitteeBrainResultPanel, { value: shape }))
      expect(html).toContain("agent")
    }
    const empty = renderToStaticMarkup(createElement(CommitteeBrainResultPanel, { value: null }))
    expect(empty).toContain("Response")
    expect(empty).not.toContain("Outbound body")
    const masked = renderToStaticMarkup(
      createElement(CommitteeBrainResultPanel, {
        value: { outbound: { body: "masked text", metadata: { purpose: "summarise" } } },
      })
    )
    expect(masked).toContain("masked text")
    expect(masked).toContain("Purpose: summarise")
  })
})
