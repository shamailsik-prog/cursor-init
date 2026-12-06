/**
 * E2E-UI-001 fail-first bundle proof.
 *
 * Builds the real Next client with NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL
 * set, then:
 * 1. Asserts a client chunk under `.next/static` contains that URL (Next inlines
 *    only a direct `process.env.NEXT_PUBLIC_...` read).
 * 2. Signs in against the Auth emulator and asserts the Committee Brain browser
 *    request goes to that origin, not the Next page origin.
 *
 * Not part of `npm run test:unit`. Run `npm run test:e2e:functions-base-url`.
 * Synthetic data only. The test server never receives provider keys and never
 * sets SIKANDER_AUTH_MODE=insecure-dev.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createWriteStream, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { connect, createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { afterEach, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")
const NEXT_BIN = path.join(ROOT, "node_modules/next/dist/bin/next")
const FIREBASE_BIN = path.join(ROOT, "node_modules/firebase-tools/lib/bin/firebase.js")
const PLAYWRIGHT_BIN = path.join(ROOT, "node_modules/@playwright/test/cli.js")

const groups: number[] = []
let stub: Server | undefined

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (!stub) {
      resolve()
      return
    }
    stub.close(() => resolve())
    stub = undefined
  })
  for (const pid of groups.splice(0)) {
    try {
      process.kill(-pid, "SIGTERM")
    } catch {
      /* already exited */
    }
  }
})

function keptEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "LANG",
    "LC_ALL",
    "USER",
    "LOGNAME",
    "SHELL",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "JAVA_HOME",
  ]) {
    const value = process.env[name]
    if (value) env[name] = value
  }
  Object.assign(env, extra)
  if (env.SIKANDER_AUTH_MODE === "insecure-dev") {
    throw new Error("refusing SIKANDER_AUTH_MODE=insecure-dev")
  }
  return env
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        reject(new Error("no port"))
        return
      }
      server.close(() => resolve(address.port))
    })
  })
}

function track(child: ChildProcess): void {
  if (child.pid) groups.push(child.pid)
}

function spawnGroup(bin: string, args: string[], env: NodeJS.ProcessEnv, logFile: string): ChildProcess {
  const log = createWriteStream(logFile)
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: ROOT,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout?.pipe(log)
  child.stderr?.pipe(log)
  track(child)
  return child
}

function tail(file: string, lines = 40): string {
  try {
    const text = readFileSync(file, "utf8")
    return text.split("\n").slice(-lines).join("\n")
  } catch {
    return ""
  }
}

async function waitForTcp(port: number, timeoutMs: number): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(port, "127.0.0.1")
      socket.once("connect", () => {
        socket.end()
        resolve(true)
      })
      socket.once("error", () => resolve(false))
    })
    if (open) return
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`timed out waiting for 127.0.0.1:${port}`)
}

function clientBundleContains(needle: string): boolean {
  const root = path.join(ROOT, ".next", "static")
  const stack = [root]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) break
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return false
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name.endsWith(".js") && readFileSync(full).includes(needle)) return true
    }
  }
  return false
}

function listenStub(port: number, allowOrigin: string): Promise<Server> {
  const server = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", allowOrigin)
    res.setHeader(
      "access-control-allow-headers",
      "authorization, content-type, x-firm-id, idempotency-key"
    )
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS")
    if (req.method === "OPTIONS") {
      res.writeHead(204)
      res.end()
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        blocked: true,
        reason: "stub",
        text: "stub",
        outbound: {
          body: "stub",
          metadata: { classification: "public", purpose: "summarise", redactionCounts: {} },
        },
      })
    )
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => resolve(server))
  })
}

it(
  "inlines the Functions base URL into the production client and the browser calls that origin",
  async () => {
    const logDir = mkdtempSync(path.join(tmpdir(), "e2e-ui-001-"))
    const authPort = await freePort()
    const hubPort = await freePort()
    const stubPort = await freePort()
    const nextPort = await freePort()
    const functionsBase = `http://127.0.0.1:${stubPort}/e2e-ui-001`
    const functionsOrigin = `http://127.0.0.1:${stubPort}`
    const pageOrigin = `http://127.0.0.1:${nextPort}`
    const email = `e2e-ui-001-${randomBytes(4).toString("hex")}@example.test`
    const password = randomBytes(18).toString("base64url")
    const redact = (text: string) => text.split(password).join("[redacted]")

    const firebaseConfig = path.join(logDir, "firebase.json")
    writeFileSync(
      firebaseConfig,
      JSON.stringify({
        emulators: {
          auth: { host: "127.0.0.1", port: authPort },
          hub: { host: "127.0.0.1", port: hubPort },
          ui: { enabled: false },
        },
      })
    )

    const emulatorLog = path.join(logDir, "auth-emulator.log")
    spawnGroup(
      FIREBASE_BIN,
      ["emulators:start", "--only", "auth", "--project", "demo-sikander", "--config", firebaseConfig],
      keptEnv({}),
      emulatorLog
    )

    stub = await listenStub(stubPort, pageOrigin)

    const buildLog = path.join(logDir, "next-build.log")
    const build = spawnSync(process.execPath, [NEXT_BIN, "build"], {
      cwd: ROOT,
      env: keptEnv({
        SIKANDER_DEPLOY_PROFILE: "local",
        SIKANDER_FUNCTIONS_API_BASE_URL: functionsBase,
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: functionsBase,
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-sikander",
        NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
        NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${authPort}`,
        FIREBASE_PROJECT_ID: "demo-sikander",
        GCLOUD_PROJECT: "demo-sikander",
        GOOGLE_CLOUD_PROJECT: "demo-sikander",
      }),
      encoding: "utf8",
      timeout: 600_000,
      maxBuffer: 32 * 1024 * 1024,
    })
    writeFileSync(buildLog, `${build.stdout ?? ""}\n${build.stderr ?? ""}`)
    expect(build.status, `next build failed\n${tail(buildLog)}`).toBe(0)
    const bridge = spawnSync(process.execPath, [path.join(ROOT, "scripts/assert-no-e2e-session-bridge.mjs")], {
      cwd: ROOT,
      encoding: "utf8",
    })
    expect(bridge.status, `${bridge.stdout ?? ""}\n${bridge.stderr ?? ""}`).toBe(0)

    const inlined = clientBundleContains(functionsBase)

    await waitForTcp(authPort, 120_000)
    let signedUp = false
    let signupStatus = 0
    for (let attempt = 0; attempt < 40 && !signedUp; attempt += 1) {
      const response = await fetch(
        `http://127.0.0.1:${authPort}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=public-web-key`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        }
      ).catch(() => null)
      signupStatus = response?.status ?? 0
      signedUp = response?.ok === true
      if (!signedUp) await new Promise((r) => setTimeout(r, 500))
    }
    expect(signedUp, `auth emulator signup failed (${signupStatus})\n${tail(emulatorLog)}`).toBe(true)

    const startLog = path.join(logDir, "next-start.log")
    spawnGroup(
      NEXT_BIN,
      ["start", "--hostname", "127.0.0.1", "--port", String(nextPort)],
      keptEnv({
        SIKANDER_AUTH_MODE: "firebase",
        SIKANDER_DEPLOY_PROFILE: "local",
        SIKANDER_FUNCTIONS_API_BASE_URL: functionsBase,
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL: functionsBase,
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-sikander",
        NEXT_PUBLIC_FIREBASE_API_KEY: "public-web-key",
        NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${authPort}`,
        FIREBASE_PROJECT_ID: "demo-sikander",
        GCLOUD_PROJECT: "demo-sikander",
        GOOGLE_CLOUD_PROJECT: "demo-sikander",
      }),
      startLog
    )

    const readyAt = Date.now()
    let ready = false
    while (Date.now() - readyAt < 120_000) {
      const response = await fetch(pageOrigin).catch(() => null)
      if (response && response.status < 500) {
        ready = true
        break
      }
      await new Promise((r) => setTimeout(r, 400))
    }
    expect(ready, `next start did not become ready\n${tail(startLog)}`).toBe(true)

    const playwrightLog = path.join(logDir, "playwright.log")
    const playwright = spawnSync(process.execPath, [PLAYWRIGHT_BIN, "test", "tests/e2e/functions-base-url.spec.ts"], {
      cwd: ROOT,
      env: keptEnv({
        PLAYWRIGHT_BASE_URL: pageOrigin,
        E2E_FUNCTIONS_ORIGIN: functionsOrigin,
        E2E_CONSOLE_EMAIL: email,
        E2E_CONSOLE_PASSWORD: password,
      }),
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const playwrightText = redact(`${playwright.stdout ?? ""}\n${playwright.stderr ?? ""}`)
    writeFileSync(playwrightLog, playwrightText)

    const problems: string[] = []
    if (!inlined) {
      problems.push(
        `client bundle .next/static does not contain the configured Functions base URL ${functionsBase}`
      )
    }
    if (playwright.status !== 0) {
      problems.push(`browser did not call ${functionsOrigin}\n${playwrightText}`)
    }
    if (problems.length > 0) {
      throw new Error(problems.join("\n\n"))
    }
  },
  900_000
)
