/**
 * HTTP client for corpus_service's published reader (scraper/routers/search.py).
 * The base URL comes from SIKANDER_CORPUS_PUBLIC_BASE_URL only. HTTPS, or HTTP to
 * loopback outside production. No user-controlled URL, no redirect, no response
 * body copied into an error. A failure is CorpusUnavailableError.
 */
import { CorpusUnavailableError } from "@/services/d5-1/corpusUnavailable"
import { mapPublicDetail, mapPublicPage, type CitationDetail, type CitationHit } from "@/platform/library/citationView"

const TIMEOUT_MS = 5_000
const MAX_BODY = 1_000_000
const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "localhost"])

export function readPublicCorpusBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SIKANDER_CORPUS_PUBLIC_BASE_URL
  if (typeof raw !== "string" || raw.trim() === "") return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new CorpusUnavailableError("misconfigured")
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new CorpusUnavailableError("misconfigured")
  }
  const loopback = LOOPBACK.has(url.hostname)
  const production = env.NODE_ENV === "production"
  if (url.protocol === "https:") {
    /* a public corpus may be remote */
  } else if (url.protocol === "http:" && !production && loopback) {
    /* emulator and local corpus_service */
  } else {
    throw new CorpusUnavailableError("misconfigured")
  }
  return url.toString().replace(/\/$/, "")
}

function join(base: string, path: string, query: Record<string, string | undefined>): string {
  const root = base.endsWith("/") ? base : `${base}/`
  const url = new URL(path.replace(/^\//, ""), root)
  const allowed = new URL(root)
  if (url.origin !== allowed.origin || !url.pathname.startsWith(allowed.pathname)) {
    throw new CorpusUnavailableError("misconfigured")
  }
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value)
  }
  return url.toString()
}

async function readJson(base: string, path: string, query: Record<string, string | undefined>): Promise<{ status: number; json: unknown }> {
  const url = join(base, path, query)
  let response: Response
  try {
    response = await fetch(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json" },
    })
  } catch {
    throw new CorpusUnavailableError("unreachable")
  }
  const length = Number(response.headers.get("content-length") ?? "0")
  if (Number.isFinite(length) && length > MAX_BODY) throw new CorpusUnavailableError("error")
  let bytes: ArrayBuffer
  try {
    bytes = await response.arrayBuffer()
  } catch {
    throw new CorpusUnavailableError("unreachable")
  }
  if (bytes.byteLength > MAX_BODY) throw new CorpusUnavailableError("error")
  if (response.status === 404) return { status: 404, json: null }
  if (!response.ok) throw new CorpusUnavailableError(response.status === 503 ? "busy" : "error")
  try {
    return { status: response.status, json: JSON.parse(new TextDecoder().decode(bytes)) as unknown }
  } catch {
    throw new CorpusUnavailableError("error")
  }
}

export function isPublicCursor(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

export class PublicCorpusClient {
  constructor(private readonly base: string) {}

  async search(q: string, limit: number, cursor: string | null): Promise<{ items: CitationHit[]; nextCursor: string | null }> {
    const page = await readJson(this.base, "search", { q, limit: String(limit), cursor: cursor ?? undefined })
    const mapped = mapPublicPage(page.json)
    if (mapped === null) throw new CorpusUnavailableError("error")
    if (mapped.nextCursor !== null && !isPublicCursor(mapped.nextCursor)) throw new CorpusUnavailableError("error")
    return mapped
  }

  async landmarks(q: string | null, limit: number, cursor: string | null): Promise<{ items: CitationHit[]; nextCursor: string | null }> {
    const page = await readJson(this.base, "landmarks", { q: q ?? undefined, limit: String(limit), cursor: cursor ?? undefined })
    const mapped = mapPublicPage(page.json)
    if (mapped === null) throw new CorpusUnavailableError("error")
    if (mapped.nextCursor !== null && !isPublicCursor(mapped.nextCursor)) throw new CorpusUnavailableError("error")
    return mapped
  }

  async detail(id: string): Promise<CitationDetail | null> {
    const [one, links] = await Promise.all([
      readJson(this.base, `cases/${id}`, {}),
      readJson(this.base, `cases/${id}/links`, {}),
    ])
    if (one.status === 404) return null
    return mapPublicDetail(one.json, links.status === 404 ? null : links.json)
  }
}
