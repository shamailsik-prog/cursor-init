/**
 * The cancel notice is recorded outside React state and rendered again after
 * the console remounts. A render that drops the notice, or a cancel path that
 * only writes component state, fails here.
 */
import { createElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { publishLiveSession } from "@/lib/console/live-session"

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: import("react").ReactNode }) =>
    createElement("a", { href }, children),
}))

vi.mock("@/app/session-actor-panel", () => ({
  SessionActorPanel: () => null,
}))

vi.mock("@/app/console-auth-provider", () => ({
  useConsoleAuth: () => ({
    idToken: "synthetic-token",
    firmId: "firm-a",
    user: { uid: "uid-render", email: "render@example.test" },
    loading: false,
    sessionConsistent: true,
    flowBusy: false,
    firmSource: "claims",
    error: null,
    signIn: async () => undefined,
    signOutUser: async () => undefined,
    acquireFlow: () => 1,
    releaseFlow: () => undefined,
  }),
}))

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

describe("cancelled step notice survives a console remount", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const key of installed.splice(0)) Reflect.deleteProperty(globalThis, key)
  })

  it("renders the recorded notice again after the console unmounts", async () => {
    const rootEl = installDom()
    publishLiveSession({
      generation: 1,
      uid: "uid-render",
      idToken: "synthetic-token",
      firmId: "firm-a",
      consistent: true,
    })
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl = vi.fn(async () => {
      await gate
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    })
    vi.stubGlobal("fetch", fetchImpl)
    const { OperatorAuditConsole } = await import("@/app/ops/operator-audit-console")
    const root: Root = createRoot(rootEl)
    await act(async () => {
      root.render(createElement(OperatorAuditConsole))
    })
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes("Read tenancy audit"))
    if (!button) throw new Error("tenancy audit button missing")
    await act(async () => {
      button.click()
    })
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled())
    publishLiveSession({ generation: 2, uid: "", idToken: null, firmId: "", consistent: false })
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(document.body.textContent).toContain("at least 1 calls sent: Read tenancy audit 200")
    expect(document.body.textContent).toContain("The server audit log is the authoritative record.")

    await act(async () => {
      root.unmount()
    })
    const again = createRoot(rootEl)
    await act(async () => {
      again.render(createElement(OperatorAuditConsole))
    })
    expect(document.body.textContent).toContain("at least 1 calls sent: Read tenancy audit 200")
    expect(document.body.textContent).toContain("The server audit log is the authoritative record.")
    await act(async () => {
      again.unmount()
    })
  }, 20_000)
})
