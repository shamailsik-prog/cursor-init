import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { afterEach, describe, expect, it } from "vitest"

const SCRIPT = path.resolve("scripts/assert-no-e2e-session-bridge.mjs")
const dirs: string[] = []

function buildTree(relativeFile: string, contents: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bridge-scan-"))
  dirs.push(dir)
  const file = path.join(dir, relativeFile)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, contents)
  mkdirSync(path.join(dir, ".next", "server"), { recursive: true })
  return dir
}

function run(dir: string) {
  return spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" })
}

describe("production bundle bridge scan", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("exits 1 when the bridge string is under static/dev", () => {
    const dir = buildTree(".next/static/dev/chunk.js", "window.__sikanderE2eSession = {}")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("static/dev/chunk.js")
  })

  it("exits 0 when the production output has no bridge string", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    const result = run(dir)
    expect(result.status).toBe(0)
  })

  it("exits 1 when the needle is only in a source map", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    writeFileSync(path.join(dir, ".next/static/chunks/app.js.map"), "window.__sikanderE2eSession = {}")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("app.js.map")
  })

  it("exits 1 when .next/static is missing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bridge-scan-"))
    dirs.push(dir)
    mkdirSync(path.join(dir, ".next", "server"), { recursive: true })
    writeFileSync(path.join(dir, ".next", "server", "app.js"), "console.log('ok')")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("static")
  })

  it("exits 1 when the top-level static directory cannot be read", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    const folder = path.join(dir, ".next/static")
    chmodSync(folder, 0)
    try {
      const result = run(dir)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("EACCES")
      expect(result.stderr).not.toContain("missing production build output")
    } finally {
      chmodSync(folder, 0o755)
    }
  })

  it("exits 1 when the needle is only in a nested server bundle", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    const nested = path.join(dir, ".next/server/chunks/app.js")
    mkdirSync(path.dirname(nested), { recursive: true })
    writeFileSync(nested, "window.__sikanderE2eSession = {}")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("server/chunks/app.js")
  })

  it("exits 1 when the needle is only in a server source map", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    writeFileSync(path.join(dir, ".next/server/app.js"), "console.log('ok')")
    writeFileSync(path.join(dir, ".next/server/app.js.map"), "window.__sikanderE2eSession = {}")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("server/app.js.map")
  })

  it("exits 1 when the needle is only under the server output", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    writeFileSync(path.join(dir, ".next/server/app.js"), "window.__sikanderE2eSession = {}")
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("server/app.js")
  })

  it("exits 2 when both static and server output are missing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bridge-scan-"))
    dirs.push(dir)
    mkdirSync(path.join(dir, ".next"), { recursive: true })
    const result = run(dir)
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("missing production build output")
  })

  it("exits 1 when a bundle directory cannot be read", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    const folder = path.join(dir, ".next/static/chunks")
    chmodSync(folder, 0)
    try {
      const result = run(dir)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("EACCES")
    } finally {
      chmodSync(folder, 0o755)
    }
  })

  it("exits 1 when a bundle file cannot be read", () => {
    const dir = buildTree(".next/static/chunks/app.js", "console.log('ok')")
    const file = path.join(dir, ".next/static/chunks/app.js")
    chmodSync(file, 0)
    try {
      const result = run(dir)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("EACCES")
    } finally {
      chmodSync(file, 0o644)
    }
  })
})
