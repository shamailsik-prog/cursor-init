#!/usr/bin/env bash
# E2E-UI-003. Run inside `firebase emulators:exec --only auth,firestore,functions`.
# Auth mode stays firebase. Do not set SIKANDER_AUTH_MODE=insecure-dev.
#
# The spec drives Next /api/d1/matters and /api/p5/tenancy. It does not depend
# on the separate base-URL bug E2E-UI-001.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Provider keys must not reach the Next test server. Names match
# platform/p1/providerKeyGuard.ts. Values are never printed.
unset AI_GATEWAY_API_KEY \
  VERCEL_AI_GATEWAY_API_KEY \
  OPENAI_API_KEY \
  AZURE_API_KEY \
  AZURE_OPENAI_API_KEY \
  ANTHROPIC_API_KEY \
  GOOGLE_GENERATIVE_AI_API_KEY \
  GEMINI_API_KEY \
  GROQ_API_KEY \
  MISTRAL_API_KEY \
  COHERE_API_KEY \
  TOGETHER_AI_API_KEY \
  TOGETHER_API_KEY \
  PERPLEXITY_API_KEY \
  XAI_API_KEY \
  DEEPSEEK_API_KEY \
  FIREWORKS_API_KEY \
  OPENROUTER_API_KEY \
  REPLICATE_API_TOKEN \
  ELEVENLABS_API_KEY \
  DEEPL_AUTH_KEY

export SIKANDER_AUTH_MODE=firebase
export SIKANDER_PERSISTENCE_MODE=firestore
export NODE_ENV=development
export FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID:-demo-sikander}"
export GCLOUD_PROJECT="${GCLOUD_PROJECT:-demo-sikander}"
export NEXT_PUBLIC_FIREBASE_PROJECT_ID="${NEXT_PUBLIC_FIREBASE_PROJECT_ID:-demo-sikander}"
export NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST="${NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST:-127.0.0.1:19099}"

PROJECT="${GCLOUD_PROJECT}"
REGION="asia-south1"
FUNC_HOST="${FIREBASE_FUNCTIONS_EMULATOR_HOST:-127.0.0.1:15001}"
export NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL="http://${FUNC_HOST}/${PROJECT}/${REGION}/api"

eval "$(node scripts/seed-e2e-ops-matter.mjs)"

if [[ -z "${E2E_CONSOLE_EMAIL:-}" || -z "${E2E_CONSOLE_PASSWORD:-}" || -z "${E2E_OPS_MATTER_ID:-}" || -z "${E2E_OPS_UID:-}" || -z "${E2E_OPS_FIRM_ID:-}" ]]; then
  echo "FAIL: ops seed did not export the session" >&2
  exit 1
fi

PORT="${E2E_OPS_PORT:-43128}"
export PLAYWRIGHT_BASE_URL="http://127.0.0.1:${PORT}"

if OLD_PID="$(lsof -ti:"$PORT" 2>/dev/null || true)"; then
  kill $OLD_PID 2>/dev/null || true
  sleep 1
fi

# `next dev` directly, so the port is the one Playwright uses. `npm run dev`
# already passes --port 43127.
: >/tmp/e2e-ops-next-dev.log
start_next() {
  npx next dev --port "$PORT" >>/tmp/e2e-ops-next-dev.log 2>&1 &
  DEV_PID=$!
}
wait_ready() {
  for _ in $(seq 1 45); do
    if curl -sf "${PLAYWRIGHT_BASE_URL}/" >/dev/null 2>&1; then
      return 0
    fi
    if ! kill -0 "$DEV_PID" 2>/dev/null; then
      return 1
    fi
    sleep 1
  done
  return 1
}
cleanup() {
  if [[ -n "${DEV_PID:-}" ]]; then
    kill "$DEV_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

start_next
if ! wait_ready; then
  # A fresh Next 16 install stops the first `next dev` to print a security
  # notice and asks for a retry. Retry the same command. Do not upgrade Next.
  kill "$DEV_PID" 2>/dev/null || true
  wait "$DEV_PID" 2>/dev/null || true
  sleep 1
  start_next
fi
if ! wait_ready; then
  echo "FAIL: Next dev did not become ready on ${PLAYWRIGHT_BASE_URL}" >&2
  tail -40 /tmp/e2e-ops-next-dev.log >&2 || true
  exit 1
fi

npx playwright test tests/e2e/ops-session-identity.spec.ts
