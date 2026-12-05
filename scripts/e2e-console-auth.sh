#!/usr/bin/env bash
# Run inside `firebase emulators:exec --only auth,firestore,functions`.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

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

eval "$(node scripts/seed-e2e-console-user.mjs)"

PORT="${E2E_CONSOLE_PORT:-43127}"
export PLAYWRIGHT_BASE_URL="http://127.0.0.1:${PORT}"
export E2E_NEXT_LOG=/tmp/e2e-next-dev.log
# shellcheck disable=SC1091
source "$ROOT/scripts/e2e-next-server.sh"

e2e_release_stale_next_lock
if ! e2e_port_free "$PORT"; then
  listeners="$(e2e_port_listeners "$PORT")"
  # shellcheck disable=SC2086
  kill -TERM $listeners 2>/dev/null || true
  sleep 1
fi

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
  # A fresh Next 16 install stops the first `next dev` to print a security
  # notice and asks for a retry. Retry the same command. Do not upgrade Next.
  e2e_stop_next "$PORT" || true
  sleep 1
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
  tail -40 /tmp/e2e-next-dev.log >&2 || true
  exit 1
fi

npx playwright test tests/e2e/console-auth.spec.ts
