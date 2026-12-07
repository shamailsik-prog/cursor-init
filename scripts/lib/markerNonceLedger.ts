/**
 * A nonce authorises a rules deploy once. The ledger sits next to the marker
 * file. A second presentation of the same nonce is refused.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export function usedNonceLedgerPath(markerPath: string): string {
  return join(dirname(markerPath), "used-marker-nonces.json")
}

function readNonces(markerPath: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(usedNonceLedgerPath(markerPath), "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
    const nonces = (parsed as { nonces?: unknown }).nonces
    if (!Array.isArray(nonces)) return []
    return nonces.filter((item): item is string => typeof item === "string")
  } catch {
    return []
  }
}

export function nonceIsUsed(markerPath: string, nonce: string): boolean {
  return readNonces(markerPath).includes(nonce)
}

export function recordUsedNonce(markerPath: string, nonce: string): void {
  const path = usedNonceLedgerPath(markerPath)
  const nonces = readNonces(markerPath)
  if (!nonces.includes(nonce)) nonces.push(nonce)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ nonces })}\n`, { encoding: "utf8" })
  renameSync(tmp, path)
}
