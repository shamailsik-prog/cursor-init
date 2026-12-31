#!/usr/bin/env bash
# ME Module 19: one anchored mutant per guard; guard must fail with AssertionError only.
set -euo pipefail
cd "$(dirname "$0")/.."

ROUTES=functions/src/http/routes.ts
IDEM=functions/src/http/idempotency.ts
OPS=functions/src/d5/argumentOps.ts
OUT=/tmp/me-r19-mutant.out
PROBE_OK=0
PROBE_TOTAL=0

restore() {
  git checkout -- "$@"
}

run_emu_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.arguments.mutant-guards.emu.test.ts -t '${pattern}'"
}

fail_guard() {
  local label="$1"
  shift
  PROBE_TOTAL=$((PROBE_TOTAL + 1))
  : >"$OUT"
  set +e
  "$@" >"$OUT" 2>&1
  local code=$?
  set -e
  echo "----- $label (exit $code) -----"
  cat "$OUT"
  echo "----- end $label -----"
  if [[ $code -eq 0 ]]; then
    echo "FAIL ($label): guard still passed with mutant enabled"
    restore "$RESTORE_FILES"
    exit 1
  fi
  if grep -qE 'error TS[0-9]+|SyntaxError|Transform failed|Unexpected token|Parse error' "$OUT"; then
    echo "FAIL ($label): compile or syntax error (exit $code); not an assertion kill"
    restore "$RESTORE_FILES"
    exit 1
  fi
  if ! grep -qE 'AssertionError|Tests:[[:space:]]+[0-9]+ failed|FAIL[[:space:]].*mutant' "$OUT"; then
    echo "FAIL ($label): command failed without assertion failure (exit $code)"
    restore "$RESTORE_FILES"
    exit 1
  fi
  PROBE_OK=$((PROBE_OK + 1))
  echo "OK ($label): assertion failure with mutant (expected)"
  restore "$RESTORE_FILES"
}

echo "Preflight: Module 19 mutant guards on clean tree..."
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npm --prefix functions test -- test/d5.arguments.mutant-guards.emu.test.ts -t 'mutant'" \
  || exit 1
echo "Preflight OK."

# R19-N1 — stored replay must redact (routes redactReplay on generateArguments)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/generateArguments/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-N1-generate-redact" run_emu_guard "mutant R19-N1 guard"

# R19-N2 — replay clearance refusal as 404 (replayAccessDeniedAsNotFound on arguments)
RESTORE_FILES=$IDEM
restore "$IDEM"
sed -i 's/scope.replayAccessDeniedAsNotFound === true/false/' "$IDEM"
fail_guard "mutant-R19-N2-replay-clearance-404" run_emu_guard "mutant R19-N2 guard"

# R19-F1 — get/list/export clearance gate (assertCanSeeSet effectiveSetClassification)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (!withinClearance(effectiveSetClassification(data), caller.clearanceLevel)) throw notFound()/if (false) throw notFound() \/\/ mutant-R19-F1/' "$OPS"
fail_guard "mutant-R19-F1-clearance-gate" run_emu_guard "mutant R19-F1 guard"

# R19-F2 — cross-firm hides as 404 not 403
RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (data.firmId !== caller.firmId) throw notFound()/if (data.firmId !== caller.firmId) throw new HttpError(403, "forbidden")/' "$OPS"
fail_guard "mutant-R19-F2-not-found-not-403" run_emu_guard "mutant R19-F2 guard"

echo "ME R19 mutant probe: ${PROBE_OK}/${PROBE_TOTAL} assertion kills."