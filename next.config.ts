import path from "node:path";
import type { NextConfig } from "next";
import { enforceFirebaseWebConfigAtBuild } from "./lib/console/firebase-web-config";
import { enforceFunctionsApiBaseUrlAtBuild } from "./lib/console/functions-api-base-url-build";

// Next joins distDir onto the project directory and rejects an absolute
// value by treating it as relative, which nests the build under the repo.
// Accept a relative directory, or an absolute one inside this project.
function configuredDistDir(): string {
  const configured = process.env.SIKANDER_NEXT_DIST_DIR?.trim();
  if (!configured) return ".next";
  const relative = path.isAbsolute(configured) ? path.relative(process.cwd(), configured) : configured;
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return ".next";
  return relative;
}

// Vercel production and preview have the public Firebase vars set. CI's
// `next build` does not set VERCEL, so this is a no-op there. A missing or
// disagreeing value fails the Vercel build before the demo project can be inlined.
enforceFirebaseWebConfigAtBuild();

// A deployed build must inline an https load balancer origin for the
// Functions `api` on both the public and the server variable. That includes
// SIKANDER_DEPLOY_PROFILE staging/stage/prod/production (any case), an
// unknown profile, VERCEL=1 with no VERCEL_ENV, VERCEL_ENV=production, and
// NODE_ENV=production with no profile and no VERCEL_ENV. http is allowed
// only for a local dev profile. A pull-request preview may omit the URL.
// The client reads process.env.NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL
// directly so Next inlines whatever this check accepted.
enforceFunctionsApiBaseUrlAtBuild();

const SECURITY_HEADERS = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*",
      "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://*.google.com",
    ].join("; "),
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // Two local Next processes (E2E-API-002) set this so they do not share .next.
  // Unset, the directory is the Next default.
  distDir: configuredDistDir(),
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // Next.js 16 blocks HMR from 127.0.0.1 unless listed; Preview and the
  // inspector must work on the IP URL as well as localhost.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // The nine F02 routes call createRouter in-process. That pulls firebase-functions
  // (and firebase-admin) into the route graph. Require them at runtime from
  // node_modules; do not bundle them. CI's Next job does not install functions/.
  serverExternalPackages: ["firebase-functions", "firebase-admin"],
};

// Not wrapped with withEve(): Phase 0 keeps `next dev` as the foundation
// inspector. The eve agent is invoked through POST /api/p1/committee-brain
// so classification + mask always run. See agent/ and platform/p1/.
export default nextConfig;
