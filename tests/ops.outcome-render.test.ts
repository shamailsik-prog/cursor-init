/**
 * /ops must not paint a non-2xx, a network failure, or a switched-off action as success.
 */
import { createElement } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { JSDOM } from "jsdom"
import { PROVIDER_KEY_ENV_NAMES } from "@/platform/p1/providerKeyGuard"
import { publishLiveSession } from "@/lib/console/live-session"
import { registerSecondActorPrompt } from "@/lib/console/second-actor-prompt"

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
const savedKeys: Record<string, string | undefined> = {}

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

function setInput(label: string, value: string) {
  const span = [...document.querySelectorAll("span")].find((node) => node.textContent === label)
  const input = span?.parentElement?.querySelector("input")
  if (!(input instanceof HTMLInputElement)) throw new Error(`missing ${label}`)
  const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")
  proto?.set?.call(input, value)
  const tracked = input as HTMLInputElement & { _valueTracker?: { setValue: (next: string) => void } }
  tracked._valueTracker?.setValue("")
  const propsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"))
  const props = propsKey
    ? (input as unknown as Record<string, { onChange?: (event: { target: HTMLInputElement; currentTarget: HTMLInputElement }) => void }>)[propsKey]
    : undefined
  props?.onChange?.({ target: input, currentTarget: input })
}

function outcome(): HTMLElement {
  const node = document.querySelector("[data-testid='ops-step-outcome']")
  if (!(node instanceof HTMLElement)) throw new Error("missing ops-step-outcome")
  return node
}

async function clickStep(label: string, until: () => boolean) {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(label))
  if (!button) throw new Error(`missing ${label}`)
  await act(async () => {
    button.click()
  })
  await vi.waitFor(
    () => {
      if (!until()) throw new Error(`waiting for ${label}`)
    },
    { timeout: 15_000 }
  )
}

describe("/ops step outcome", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    registerSecondActorPrompt(null)
    for (const key of installed.splice(0)) Reflect.deleteProperty(globalThis, key)
    for (const name of PROVIDER_KEY_ENV_NAMES) {
      if (savedKeys[name] === undefined) delete process.env[name]
      else process.env[name] = savedKeys[name]
    }
  })

  async function mount() {
    for (const name of PROVIDER_KEY_ENV_NAMES) {
      savedKeys[name] = process.env[name]
      delete process.env[name]
    }
    const rootEl = installDom()
    publishLiveSession({
      generation: 1,
      uid: "uid-render",
      idToken: "synthetic-token",
      firmId: "firm-a",
      consistent: true,
    })
    const { OperatorAuditConsole } = await import("@/app/ops/operator-audit-console")
    const root: Root = createRoot(rootEl)
    await act(async () => {
      root.render(createElement(OperatorAuditConsole))
    })
    return root
  }

  it("shows a confirmed 200 as success and a 404, 422, 500 and network error as distinct non-success states", async () => {
    const responses: Array<{ status: number; body: unknown } | "network"> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const next = responses.shift()
        if (!next || next === "network") throw new Error("socket hang up")
        return new Response(JSON.stringify(next.body), {
          status: next.status,
          headers: { "content-type": "application/json" },
        })
      })
    )
    const root = await mount()

    responses.push({ status: 200, body: { items: [] } })
    await clickStep("Read tenancy audit", () => outcome().getAttribute("data-outcome") === "success")
    expect(outcome().getAttribute("data-outcome")).toBe("success")
    expect(outcome().className).toContain("emerald")
    expect(outcome().textContent).toBe("Tenancy audit read")
    const recorded = document.querySelector("[data-testid='ops-log-outcome']")
    expect(recorded?.getAttribute("data-outcome")).toBe("success")
    expect(recorded?.getAttribute("data-http-status")).toBe("200")
    expect(recorded?.textContent).toContain("Recorded")

    responses.push({ status: 404, body: { error: "missing_package" } })
    await clickStep("set_closure_adjudication_debt_burndown_target", () => outcome().getAttribute("data-outcome") === "not_found")
    expect(outcome().getAttribute("data-outcome")).toBe("not_found")
    expect(outcome().className).not.toContain("emerald")
    expect(outcome().textContent).toContain("Not found")
    expect(outcome().textContent).not.toContain("action sent")

    responses.push({ status: 422, body: { error: "validation_blocked" } })
    await clickStep("rebaseline_closure_adjudication_burndown_forecast", () => outcome().getAttribute("data-outcome") === "client_error")
    expect(outcome().getAttribute("data-outcome")).toBe("client_error")
    expect(outcome().textContent).toContain("Client error")
    expect(outcome().className).not.toContain("emerald")

    responses.push({ status: 500, body: { error: { code: "upstream_failed" } } })
    await clickStep("acknowledge_closure_burndown_settlement_drift", () => outcome().getAttribute("data-outcome") === "server_error")
    expect(outcome().getAttribute("data-outcome")).toBe("server_error")
    expect(outcome().textContent).toContain("Server error")
    expect(outcome().className).not.toContain("emerald")

    responses.push("network")
    await clickStep(
      "checkpoint_closure_settlement_post_resolution_verification",
      () => outcome().getAttribute("data-outcome") === "network_error"
    )
    expect(outcome().getAttribute("data-outcome")).toBe("network_error")
    expect(outcome().textContent).toContain("Network error")
    expect(outcome().className).not.toContain("emerald")

    const badges = [...document.querySelectorAll("[data-testid='ops-log-outcome']")]
    const falseGreen = badges.filter(
      (badge) => badge.getAttribute("data-outcome") === "success" && Number(badge.getAttribute("data-http-status")) >= 400
    )
    expect(falseGreen).toEqual([])
    await act(async () => {
      root.unmount()
    })
  }, 20_000)

  it("shows every batch item and an honest zero-succeeded count when the lattice answers 404", async () => {
    let prompted = 0
    registerSecondActorPrompt(async () => {
      prompted += 1
      return { idToken: "second-token", uid: "uid-other" }
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(JSON.stringify({ error: "feature_disabled", flag: "LEGACY_GOVERNANCE_CHAINS" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })
      })
    )
    const root = await mount()
    await act(async () => {
      setInput("matterId", "matter-synthetic")
      setInput("packageId", "package-synthetic")
    })
    expect([...document.querySelectorAll("input")].some((node) => (node as HTMLInputElement).value === "matter-synthetic")).toBe(true)
    expect([...document.querySelectorAll("input")].some((node) => (node as HTMLInputElement).value === "package-synthetic")).toBe(true)
    await clickStep("Batch E actions", () => {
      const text = document.querySelector("[data-testid='ops-step-outcome']")?.textContent ?? ""
      if (text.includes("matter/package")) throw new Error(text)
      return text.includes("0 succeeded")
    })
    const shown = outcome()
    expect(shown.getAttribute("data-outcome")).not.toBe("success")
    expect(shown.className).not.toContain("emerald")
    expect(shown.textContent).toContain("0 succeeded")
    const items = [...document.querySelectorAll("[data-testid='ops-batch-item']")]
    expect(items.length).toBeGreaterThan(30)
    expect(items.every((item) => item.getAttribute("data-outcome") !== "success")).toBe(true)
    expect(items.every((item) => item.getAttribute("data-outcome") === "switched_off")).toBe(true)
    expect(prompted).toBe(0)
    const summary = document.querySelector("[data-testid='ops-batch-summary']")
    expect(summary?.textContent?.startsWith("0 succeeded")).toBe(true)
    await act(async () => {
      root.unmount()
    })
  }, 20_000)
})
