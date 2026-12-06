#!/usr/bin/env bash
# Starts the lawyer journey with a filesystem vault the Functions emulator can read.
# The vault env is exported before emulators:exec so the functions runtime inherits it.
# The inner script must not replace the key or the backend.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# shellcheck disable=SC1091
source "$ROOT/scripts/e2e-document-vault.sh"

cleanup() {
  if [[ -n "${SIKANDER_DOCUMENT_OBJECT_ROOT:-}" && -d "${SIKANDER_DOCUMENT_OBJECT_ROOT}" ]]; then
    rm -rf "${SIKANDER_DOCUMENT_OBJECT_ROOT}"
  fi
}
trap cleanup EXIT

npm run functions:build
exec firebase emulators:exec --only auth,firestore,functions --project demo-sikander \
  "FIREBASE_FUNCTIONS_EMULATOR_HOST=127.0.0.1:15001 bash scripts/e2e-lawyer-journey.sh"
