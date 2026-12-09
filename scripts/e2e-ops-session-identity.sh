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

if [[ -z "${E2E_CONSOLE_EMAIL:-}" || -z "${E2E_CONSOLE_PASSWORD:-}" || -z "${E2E_OPS_MATTER_ID:-}" || -z "${E2E_OPS_UID:-}" || -z "${E2E_OPS_FIRM_ID:-}" || -z "${E2E_OPS_EMAIL_C:-}" || -z "${E2E_OPS_PASSWORD_C:-}" || -z "${E2E_OPS_UID_C:-}" ]]; then
  echo "FAIL: ops seed did not export the session" >&2
  exit 1
fi

PORT="${E2E_OPS_PORT:-43128}"
export PLAYWRIGHT_BASE_URL="http://127.0.0.1:${PORT}"
export E2E_NEXT_LOG="$(mktemp "${TMPDIR:-/tmp}/e2e-next-${PORT}.XXXXXX.log")"
# shellcheck disable=SC1091
source "$ROOT/scripts/e2e-next-server.sh"

wait_ready() {
  for _ in $(seq 1 45); do
    if curl -sf "${PLAYWRIGHT_BASE_URL}/" >/dev/null 2>&1; then
      return 0
    fi
    if ! kill -0 "$E2E_NEXT_PID" 2>/dev/null; then
      return 1
    fi
    sleep 1
  done
  return 1
}
cleanup() {
  e2e_stop_next "$PORT"
}
trap cleanup EXIT

# Next 16 answers the first request, then exits to print a security notice.
# wait_ready can succeed on that request. A process that is gone two seconds
# later is that stop. Retry the same command. Do not upgrade Next.
next_stayed_up() {
  sleep 2
  kill -0 "$E2E_NEXT_PID" 2>/dev/null
}

e2e_start_next "$PORT"
if ! wait_ready || ! next_stayed_up; then
  e2e_stop_next "$PORT" || true
  if ! e2e_wait_port_free "$PORT"; then
    echo "FAIL: port ${PORT} stayed in use" >&2
    exit 1
  fi
  e2e_start_next "$PORT"
fi
if ! wait_ready || ! next_stayed_up; then
  echo "FAIL: Next dev did not become ready on ${PLAYWRIGHT_BASE_URL}" >&2
  tail -40 "$E2E_NEXT_LOG" >&2 || true
  exit 1
fi

# shellcheck disable=SC2086
npx playwright test ${E2E_OPS_SPECS:-tests/e2e/ops-session-identity.spec.ts tests/e2e/ops-session-switch.spec.ts tests/e2e/ops-session-inflight.spec.ts tests/e2e/ops-call-hang.spec.ts tests/e2e/ops-session-cross-user.spec.ts tests/e2e/ops-second-actor-reprompt.spec.ts}
