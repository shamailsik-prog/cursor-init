/**
 * PR306-CI-001 fail-first browser proof.
 *
 * The Next production server and the real Functions emulator `api` are on
 * different origins. Playwright drives the console (no stub HTTP server):
 * an allowlisted origin completes the preflight and the Committee Brain POST;
 * a second origin is blocked by the browser.
 *
 * Not part of `npm run test:unit`. Run `npm run test:e2e:functions-cors`.
 * Synthetic data only. Child processes do not receive provider keys and never
 * set SIKANDER_AUTH_MODE=insecure-dev.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createWriteStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { connect, createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { afterEach, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "..")
const FIREBASE_CONFIG = path.join(ROOT, ".e2e-pr306-firebase.json")
const NEXT_BIN = path.join(ROOT, "node_modules/next/dist/bin/next")
const FIREBASE_BIN = path.join(ROOT, "node_modules/firebase-tools/lib/bin/firebase.js")
const PLAYWRIGHT_BIN = path.join(ROOT, "node_modules/@playwright/test/cli.js")

/** Same names as ci_gates/check_next_ai_egress.py PROVIDER_KEY_ENV_NAMES. */
const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const

const groups: number[] = []

afterEach(() => {
  rmSync(FIREBASE_CONFIG, { force: true })
  for (const pid of groups.splice(0)) {
    try {
      process.kill(-pid, "SIGTERM")
    } catch {
      /* already exited */
    }
  }
})

function scrubProviderKeys(): void {
  for (const name of PROVIDER_KEYS) delete process.env[name]
}

function keptEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  scrubProviderKeys()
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
  for (const name of PROVIDER_KEYS) delete env[name]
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

function tail(file: string, lines = 60): string {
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

async function waitForHttp(url: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const response = await fetch(url).catch(() => null)
    if (response && response.status < 500) return true
    await new Promise((r) => setTimeout(r, 400))
  }
  return false
}

it(
  "browser on an allowlisted origin calls the real functions emulator and a second origin is blocked",
  async () => {
    scrubProviderKeys()
    const logDir = mkdtempSync(path.join(tmpdir(), "pr306-ci-001-"))
    const authPort = await freePort()
    const firestorePort = await freePort()
    const functionsPort = await freePort()
    const hubPort = await freePort()
    const allowedPort = await freePort()
    const disallowedPort = await freePort()
    const allowedOrigin = `http://127.0.0.1:${allowedPort}`
    const disallowedOrigin = `http://127.0.0.1:${disallowedPort}`
    const functionsOrigin = `http://127.0.0.1:${functionsPort}`
    const functionsBase = `${functionsOrigin}/demo-sikander/asia-south1/api`
    const email = `pr306-ci-001-${randomBytes(4).toString("hex")}@example.test`
    const password = randomBytes(18).toString("base64url")
    const redact = (text: string) => text.split(password).join("[redacted]")

    writeFileSync(
      FIREBASE_CONFIG,
      JSON.stringify({
        functions: { source: "functions", runtime: "nodejs22" },
        firestore: { rules: "firestore.rules", indexes: "firestore.indexes.json" },
        emulators: {
          auth: { host: "127.0.0.1", port: authPort },
          firestore: { host: "127.0.0.1", port: firestorePort },
          functions: { host: "127.0.0.1", port: functionsPort },
          hub: { host: "127.0.0.1", port: hubPort },
          ui: { enabled: false },
        },
      })
    )

    const functionsBuildLog = path.join(logDir, "functions-build.log")
    const functionsBuild = spawnSync(process.execPath, [path.join(ROOT, "functions/build.mjs")], {
      cwd: path.join(ROOT, "functions"),
      env: keptEnv({}),
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    writeFileSync(functionsBuildLog, `${functionsBuild.stdout ?? ""}\n${functionsBuild.stderr ?? ""}`)
    expect(functionsBuild.status, `functions build failed\n${tail(functionsBuildLog)}`).toBe(0)

    const emulatorLog = path.join(logDir, "emulators.log")
    spawnGroup(
      FIREBASE_BIN,
      ["emulators:start", "--only", "auth,firestore,functions", "--project", "demo-sikander", "--config", FIREBASE_CONFIG],
      keptEnv({
        SIKANDER_CONSOLE_ALLOWED_ORIGINS: allowedOrigin,
        GCLOUD_PROJECT: "demo-sikander",
        FIREBASE_PROJECT_ID: "demo-sikander",
        GOOGLE_CLOUD_PROJECT: "demo-sikander",
      }),
      emulatorLog
    )

    const nextEnv = {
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
    }
    const buildLog = path.join(logDir, "next-build.log")
    const build = spawnSync(process.execPath, [NEXT_BIN, "build"], {
      cwd: ROOT,
      env: keptEnv(nextEnv),
      encoding: "utf8",
      timeout: 600_000,
      maxBuffer: 32 * 1024 * 1024,
    })
    writeFileSync(buildLog, `${build.stdout ?? ""}\n${build.stderr ?? ""}`)
    expect(build.status, `next build failed\n${tail(buildLog)}`).toBe(0)

    await waitForTcp(authPort, 180_000)
    await waitForTcp(functionsPort, 180_000)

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

    const probeLog = path.join(logDir, "preflight-probe.log")
    let probeText = ""
    let functionLoaded = false
    const probeUrl = `${functionsBase}/api/platform/brain/committeeBrain`
    for (let attempt = 0; attempt < 60 && !functionLoaded; attempt += 1) {
      const response = await fetch(probeUrl, {
        method: "OPTIONS",
        headers: {
          Origin: allowedOrigin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization,content-type,x-firm-id,idempotency-key",
        },
      }).catch((err: unknown) => err)
      if (response instanceof Response) {
        const body = await response.text()
        probeText = `status ${response.status}\n${[...response.headers].map(([k, v]) => `${k}: ${v}`).join("\n")}\n${body.slice(0, 500)}`
        const type = response.headers.get("content-type") ?? ""
        functionLoaded = type.includes("json") || response.status === 204 || body.includes("method_not_allowed")
      } else {
        probeText = response instanceof Error ? response.message : "probe failed"
      }
      if (!functionLoaded) await new Promise((r) => setTimeout(r, 500))
    }
    writeFileSync(probeLog, probeText)
    expect(functionLoaded, `functions emulator did not load api\n${probeText}\n${tail(emulatorLog)}`).toBe(true)

    const allowedLog = path.join(logDir, "next-allowed.log")
    const disallowedLog = path.join(logDir, "next-disallowed.log")
    spawnGroup(NEXT_BIN, ["start", "--hostname", "127.0.0.1", "--port", String(allowedPort)], keptEnv(nextEnv), allowedLog)
    spawnGroup(
      NEXT_BIN,
      ["start", "--hostname", "127.0.0.1", "--port", String(disallowedPort)],
      keptEnv(nextEnv),
      disallowedLog
    )
    const allowedReady = await waitForHttp(allowedOrigin, 120_000)
    const disallowedReady = await waitForHttp(disallowedOrigin, 120_000)
    expect(allowedReady, `allowed next start did not become ready\n${tail(allowedLog)}`).toBe(true)
    expect(disallowedReady, `disallowed next start did not become ready\n${tail(disallowedLog)}`).toBe(true)

    const playwrightLog = path.join(logDir, "playwright.log")
    const playwright = spawnSync(process.execPath, [PLAYWRIGHT_BIN, "test", "tests/e2e/functions-cors.spec.ts"], {
      cwd: ROOT,
      env: keptEnv({
        PLAYWRIGHT_BASE_URL: allowedOrigin,
        E2E_ALLOWED_ORIGIN: allowedOrigin,
        E2E_DISALLOWED_ORIGIN: disallowedOrigin,
        E2E_FUNCTIONS_ORIGIN: functionsOrigin,
        E2E_CONSOLE_EMAIL: email,
        E2E_CONSOLE_PASSWORD: password,
      }),
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const playwrightText = redact(`${playwright.stdout ?? ""}\n${playwright.stderr ?? ""}`)
    writeFileSync(playwrightLog, `probe ${probeUrl}\n${probeText}\n\n${playwrightText}`)
    expect(playwright.status, `browser CORS proof failed\n${playwrightText}\n\nprobe:\n${probeText}\nemulator:\n${tail(emulatorLog)}`).toBe(0)
  },
  900_000
)
