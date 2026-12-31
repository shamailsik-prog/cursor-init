#!/usr/bin/env bash
# ME Module 15: one anchored mutant per guard; guard must fail with AssertionError only.
set -euo pipefail
cd "$(dirname "$0")/.."

OPS=functions/src/d4/styleLearner/ops.ts
ACCESS=functions/src/d4/styleLearner/access.ts
RULES=firestore.rules
EMU=functions/test/d4.style-learner.mutant-guards.emu.test.ts
RULEST=tests/style-learner.rules.test.ts
OUT=/tmp/me-r15-mutant.out
PROBE_OK=0
PROBE_TOTAL=0

restore() {
  git checkout -- "$@"
}

run_emu_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d4.style-learner.mutant-guards.emu.test.ts -t '${pattern}'"
}

run_rules_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npx vitest run tests/style-learner.rules.test.ts -t '${pattern}'"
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
  if grep -qE 'error TS[0-9]+|SyntaxError|Transform failed' "$OUT"; then
    echo "FAIL ($label): compile error; not an assertion kill"
    restore "$RESTORE_FILES"
    exit 1
  fi
  if ! grep -q 'AssertionError' "$OUT"; then
    echo "FAIL ($label): no AssertionError (exit $code)"
    restore "$RESTORE_FILES"
    exit 1
  fi
  PROBE_OK=$((PROBE_OK + 1))
  echo "OK ($label)"
  restore "$RESTORE_FILES"
}

if ! git diff --quiet -- "$OPS" "$ACCESS" "$EMU" "$RULEST" "$RULES"; then
  echo "FAIL: mutant probe requires clean tree for target files"
  exit 1
fi

echo "Preflight: Module 15 mutant guards..."
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npm --prefix functions test -- test/d4.style-learner.mutant-guards.emu.test.ts -t 'mutant'" || exit 1
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npx vitest run tests/style-learner.rules.test.ts -t 'mutant M14'" || exit 1

RESTORE_FILES=$OPS
sed -i 's/if (!isKnownClassification(draft.classification)) throw notFound()/if (false \&\& !isKnownClassification(draft.classification)) throw notFound()/' "$OPS"
fail_guard "M2" run_emu_guard "mutant M2"

RESTORE_FILES=$OPS
sed -i 's/return rankOf(prior) >= rankOf(next) ? prior : next/return next/' "$OPS"
fail_guard "M3" run_emu_guard "mutant M3"

RESTORE_FILES=$OPS
sed -i 's/if (prior \&\& !withinClearance(prior.classification, caller.clearanceLevel)) throw notFound()/if (false) throw notFound()/' "$OPS"
fail_guard "M4" run_emu_guard "mutant M4"

RESTORE_FILES=$ACCESS
sed -i 's/if (!row || row.firmId !== caller.firmId) throw notFound()/if (!row) throw notFound()/' "$ACCESS"
fail_guard "M6" run_emu_guard "mutant M6"

RESTORE_FILES=$OPS
sed -i 's/await requireIngestAuthority(caller, scope, partnerUserId)/void caller; void scope; void partnerUserId; \/\/ requireIngestAuthority disabled/' "$OPS"
fail_guard "M7" run_emu_guard "mutant M7"

RESTORE_FILES=$OPS
sed -i 's/if (!withinClearance(profileRow.classification, caller.clearanceLevel)) throw notFound()/if (false) throw notFound()/' "$OPS"
fail_guard "M8" run_emu_guard "mutant M8"

RESTORE_FILES=$OPS
sed -i 's/const classification = maxClassification(profileRow.classification, draft.classification)/const classification = profileRow.classification/' "$OPS"
fail_guard "M9" run_emu_guard "mutant M9"

RESTORE_FILES=$OPS
sed -i 's/const classification = neverLower(priorClass, label)/const classification = label/' "$OPS"
fail_guard "M10" run_emu_guard "mutant M10"

RESTORE_FILES=$RULES
sed -i 's/&& isMember(resource.data.matterId)//' "$RULES"
fail_guard "M14" run_rules_guard "mutant M14"

echo "Mutant kill table: ${PROBE_OK}/${PROBE_TOTAL} killed with AssertionError"