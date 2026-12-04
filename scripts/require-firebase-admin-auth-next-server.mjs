/**
 * After `next build`, load firebase-admin auth the way the built server does.
 *
 * Turbopack's external loader (`externalImport` in
 * `.next/server/chunks/[turbopack]_runtime.js`) does `import("<id>/auth")`.
 * The id is a symlink under `.next/node_modules` to the root firebase-admin.
 * That package is CJS, so the import runs `require("jose")` inside jwks-rsa.
 * Node 22 enables require(esm) by default; this script turns it off, which is
 * the failure on the Vercel nodejs22.x runtime
 * (`Failed to load external module firebase-admin/auth: ERR_REQUIRE_ESM`).
 *
 * Usage: node scripts/require-firebase-admin-auth-next-server.mjs
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const chunksDir = path.join(root, ".next", "server", "chunks")
const serverDir = path.join(root, ".next", "server")

if (!fs.existsSync(chunksDir)) {
  console.error("missing .next/server/chunks — run next build first")
  process.exit(1)
}

const chunkName = fs.readdirSync(chunksDir).find((name) => /^\[externals\]_firebase-admin_auth_.*\.js$/.test(name))
if (!chunkName) {
  console.error("no [externals]_firebase-admin_auth chunk in the build")
  process.exit(1)
}

const chunkPath = path.join(chunksDir, chunkName)
const chunk = fs.readFileSync(chunkPath, "utf8")
const id = /a\.y\("([^"]+)"\)/.exec(chunk)?.[1]
if (!id || !id.endsWith("/auth")) {
  console.error(`auth external chunk does not import an /auth id: ${chunkName}`)
  process.exit(1)
}

const pkg = id.slice(0, id.indexOf("/"))
const link = path.join(root, ".next", "node_modules", pkg)
if (!fs.existsSync(link)) {
  console.error(`built external symlink missing: .next/node_modules/${pkg}`)
  process.exit(1)
}

const traced = path.join(root, ".next", "server", "app", "api", "p5", "tenancy", "route.js.nft.json")
const nft = JSON.parse(fs.readFileSync(traced, "utf8"))
const nestedJose = (nft.files ?? []).some((file) => file.includes("node_modules/jwks-rsa/node_modules/jose/package.json"))
if (!nestedJose) {
  console.error("tenancy trace does not include jwks-rsa's nested jose")
  process.exit(1)
}

console.log(`chunk ${path.relative(root, chunkPath)}`)
console.log(`external import ${id}`)

const out = execFileSync(
  process.execPath,
  [
    "--no-experimental-require-module",
    "--input-type=module",
    "-e",
    `const m = await import(${JSON.stringify(id)});
     if (typeof m.getAuth !== "function") { console.error("getAuth missing"); process.exit(2); }
     process.stdout.write("SERVER_EXTERNAL_IMPORT_OK\\n");`,
  ],
  { cwd: serverDir, encoding: "utf8" }
)
process.stdout.write(out)

const probe = execFileSync(
  process.execPath,
  ["--no-experimental-require-module", path.join(root, "scripts", "require-firebase-admin-auth.cjs")],
  { cwd: root, encoding: "utf8" }
)
process.stdout.write(probe)
if (!out.includes("SERVER_EXTERNAL_IMPORT_OK") || !probe.includes("AUTH_REQUIRE_OK")) process.exit(1)
