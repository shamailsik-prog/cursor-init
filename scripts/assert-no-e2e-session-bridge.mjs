/**
 * Production bundles must not contain the dev-only Firebase session bridge.
 * Run after `next build`, against the `.next` output in the working directory.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

const needle = "__sikanderE2eSession"
const root = path.resolve(".next")
const hits = []

function walk(dir) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return false
  }
  for (const name of entries) {
    if (name === "dev") continue
    const full = path.join(dir, name)
    const info = statSync(full)
    if (info.isDirectory()) walk(full)
    else if (name.endsWith(".js") && readFileSync(full).includes(needle)) {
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
if (hits.length > 0) {
  console.error(`production bundle contains the e2e session bridge:\n${hits.join("\n")}`)
  process.exit(1)
}
console.log("production bundle has no e2e session bridge")
