/**
 * Response CSP for the console.
 *
 * headers() in next.config.ts calls securityHeaders(process.env) at build
 * time, so the value written into the routes manifest is the policy for
 * that build. Loopback and ws origins, and script 'unsafe-eval', are added
 * only when isLocalDevFunctionsBuild is true. A staging, production, or
 * Vercel preview build does not receive them.
 *
 * connect-src lists 'self', the configured Functions origin when one is
 * set, and the Firebase and Google hosts the browser client calls. It does
 * not use a scheme source (https: or wss:).
 */
import { isLocalDevFunctionsBuild } from "./functions-api-base-url-build"

const FIREBASE_GOOGLE_CONNECT = [
  "https://identitytoolkit.googleapis.com",
  "https://securetoken.googleapis.com",
  "https://firebaseinstallations.googleapis.com",
  "https://firestore.googleapis.com",
  "https://firebase.googleapis.com",
  "https://www.googleapis.com",
  "https://accounts.google.com",
  "https://apis.google.com",
  "https://*.firebaseapp.com",
  "wss://*.firebaseio.com",
] as const

const LOOPBACK_CONNECT = [
  "http://127.0.0.1:*",
  "http://localhost:*",
  "ws://127.0.0.1:*",
  "ws://localhost:*",
] as const

export function functionsConnectOrigin(env: NodeJS.ProcessEnv): string {
  const raw = (env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL ?? "").trim()
  if (raw === "") return ""
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:" && url.protocol !== "http:") return ""
    return url.origin
  } catch {
    return ""
  }
}

export function connectSrc(env: NodeJS.ProcessEnv): string {
  const parts: string[] = ["'self'"]
  if (isLocalDevFunctionsBuild(env)) parts.push(...LOOPBACK_CONNECT)
  const origin = functionsConnectOrigin(env)
  if (origin !== "" && !parts.includes(origin)) parts.push(origin)
  parts.push(...FIREBASE_GOOGLE_CONNECT)
  return `connect-src ${parts.join(" ")}`
}

export function scriptSrc(env: NodeJS.ProcessEnv): string {
  if (isLocalDevFunctionsBuild(env)) return "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
  return "script-src 'self' 'unsafe-inline'"
}

export function contentSecurityPolicy(env: NodeJS.ProcessEnv): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    scriptSrc(env),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    connectSrc(env),
    "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://*.google.com",
  ].join("; ")
}

export function securityHeaders(env: NodeJS.ProcessEnv = process.env): Array<{ key: string; value: string }> {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ]
}
