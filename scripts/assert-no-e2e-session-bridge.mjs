/**
 * Production bundles must not contain the dev-only Firebase session bridge.
 * Run after `next build`, against the `.next` output in the working directory.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const needle = "__sikanderE2eSession"
const root = path.resolve(".next")
const hits = []

function failScan(err, full) {
  const code = err && err.code ? err.code : "UNKNOWN"
  console.error(`bridge scan failed (${code}) at ${full}`)
  process.exit(1)
}

function walk(dir) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch (err) {
    if (err && err.code === "ENOENT") return false
    failScan(err, dir)
  }
  for (const name of entries) {
    const full = path.join(dir, name)
    let text
    try {
      text = readFileSync(full)
    } catch (err) {
      if (err && err.code === "ENOENT") continue
      if (err && err.code === "EISDIR") {
        walk(full)
        continue
      }
      failScan(err, full)
    }
    if ((name.endsWith(".js") || name.endsWith(".js.map")) && text.includes(needle)) {
      hits.push(path.relative(root, full))
    }
  }
  return true
}

const staticOk = walk(path.join(root, "static"))
const serverOk = walk(path.join(root, "server"))
if (!staticOk && !serverOk) {
  console.error(`missing production build output at ${root}`)
  process.exit(2)
}
if (!staticOk) {
  console.error(`missing production build output at ${root}/static`)
  process.exit(1)
}
if (hits.length > 0) {
  console.error(`production bundle contains the e2e session bridge:\n${hits.join("\n")}`)
  process.exit(1)
}
console.log("production bundle has no e2e session bridge")
