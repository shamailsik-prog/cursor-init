/**
 * `npm test` for functions/. Forwards any extra vitest args.
 * CI sets VITEST_SHARD (for example 1/3) so each Cloud Functions runner
 * executes one slice of the same file list. Unset, the full list runs.
 * The shard is a single index/count token, never a shell fragment.
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const shard = (process.env.VITEST_SHARD ?? "").trim()
if (shard !== "" && !/^[1-9]\d*\/[1-9]\d*$/.test(shard)) {
  console.error("VITEST_SHARD must look like 1/3")
  process.exit(2)
}
const [index, count] = shard === "" ? [null, null] : shard.split("/").map((part) => Number(part))
if (index !== null && index > count) {
  console.error("VITEST_SHARD index must be <= count")
  process.exit(2)
}

const here = path.dirname(fileURLToPath(import.meta.url))
const vitest = path.join(here, "..", "node_modules", "vitest", "vitest.mjs")
const args = [vitest, "run", ...process.argv.slice(2)]
if (shard !== "") args.push("--shard", shard)

const result = spawnSync(process.execPath, args, { stdio: "inherit" })
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
