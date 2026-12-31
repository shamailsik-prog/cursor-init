#!/usr/bin/env bash
# Lawyer-journey Playwright suite. Run inside firebase emulators:exec
# (auth, firestore, functions). Synthetic data only. Auth mode is firebase.
# Provider keys are cleared in this process. No court dispatch and no WhatsApp send.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Names only. Values are never printed.
PROVIDER_KEYS=(
  AI_GATEWAY_API_KEY
  VERCEL_AI_GATEWAY_API_KEY
  OPENAI_API_KEY
  AZURE_API_KEY
  AZURE_OPENAI_API_KEY
  ANTHROPIC_API_KEY
  GOOGLE_GENERATIVE_AI_API_KEY
  GEMINI_API_KEY
  GROQ_API_KEY
  MISTRAL_API_KEY
  COHERE_API_KEY
  TOGETHER_AI_API_KEY
  TOGETHER_API_KEY
  PERPLEXITY_API_KEY
  XAI_API_KEY
  DEEPSEEK_API_KEY
  FIREWORKS_API_KEY
  OPENROUTER_API_KEY
  REPLICATE_API_TOKEN
  ELEVENLABS_API_KEY
  DEEPL_AUTH_KEY
  SIKANDER_CORPUS_PUBLIC_BASE_URL
  SIKANDER_CORPUS_READER_URL
  SIKANDER_CORPUS_READER_CA
  SIKANDER_CORPUS_MAX_STALENESS_HOURS
)
for name in "${PROVIDER_KEYS[@]}"; do
  unset "$name" || true
done

export SIKANDER_AUTH_MODE=firebase
export SIKANDER_PERSISTENCE_MODE=firestore
export NODE_ENV=development
export FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID:-demo-sikander}"
export GCLOUD_PROJECT="${GCLOUD_PROJECT:-demo-sikander}"
export NEXT_PUBLIC_FIREBASE_PROJECT_ID="${NEXT_PUBLIC_FIREBASE_PROJECT_ID:-demo-sikander}"
export NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST="${NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST:-127.0.0.1:19099}"
# Same filesystem vault the Functions emulator was started with. Sourcing this
# does not replace a key or root that is already set.
# shellcheck disable=SC1091
source "$ROOT/scripts/e2e-document-vault.sh"

PROJECT="${GCLOUD_PROJECT}"
REGION="asia-south1"
FUNC_HOST="${FIREBASE_FUNCTIONS_EMULATOR_HOST:-127.0.0.1:15001}"
export NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL="http://${FUNC_HOST}/${PROJECT}/${REGION}/api"
export E2E_FUNCTIONS_BASE="${NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL}"

eval "$(node scripts/seed-e2e-lawyer-journey.mjs)"

PORT="${E2E_LAWYER_PORT:-43131}"
export PLAYWRIGHT_BASE_URL="http://127.0.0.1:${PORT}"
export E2E_NEXT_LOG="$(mktemp "${TMPDIR:-/tmp}/e2e-lawyer-${PORT}.XXXXXX.log")"
# shellcheck disable=SC1091
source "$ROOT/scripts/e2e-next-server.sh"

cleanup() {
  e2e_stop_next "$PORT"
}
trap cleanup EXIT
e2e_start_next "$PORT"
ready=0
for _ in $(seq 1 45); do
  if curl -sf "${PLAYWRIGHT_BASE_URL}/" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$E2E_NEXT_PID" 2>/dev/null; then
    break
  fi
  sleep 1
done
if [[ "$ready" -ne 1 ]]; then
  e2e_stop_next "$PORT" || true
  if ! e2e_wait_port_free "$PORT"; then
    echo "FAIL: port ${PORT} stayed in use" >&2
    exit 1
  fi
  e2e_start_next "$PORT"
  for _ in $(seq 1 45); do
    if curl -sf "${PLAYWRIGHT_BASE_URL}/" >/dev/null 2>&1; then
      ready=1
      break
    fi
    if ! kill -0 "$E2E_NEXT_PID" 2>/dev/null; then
      break
    fi
    sleep 1
  done
fi
if [[ "$ready" -ne 1 ]]; then
  echo "FAIL: Next dev did not become ready on ${PLAYWRIGHT_BASE_URL}" >&2
  tail -40 "$E2E_NEXT_LOG" >&2 || true
  exit 1
fi

npx playwright test tests/e2e/lawyer-journey.spec.ts tests/e2e/citation-viewer.spec.ts tests/e2e/statutes-viewer.spec.ts tests/e2e/vault-viewer.spec.ts tests/e2e/ghost-writer.spec.ts tests/e2e/compendium.spec.ts tests/e2e/d5-internal-discovery.spec.ts tests/e2e/knowledge.spec.ts tests/e2e/l35-unreported.spec.ts tests/e2e/matter-index.spec.ts tests/e2e/notifications.spec.ts tests/e2e/l111-draft-critique.spec.ts tests/e2e/d7-trial.spec.ts tests/e2e/l113-cross-exam.spec.ts tests/e2e/l22-roster.spec.ts tests/e2e/l48-dashboard.spec.ts tests/e2e/l112-argument-strategy.spec.ts --workers=1
