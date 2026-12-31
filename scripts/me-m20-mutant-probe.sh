#!/usr/bin/env bash
# Module 20: one anchored mutant per guard; target test must fail with an AssertionError.
# Restores from a working-tree snapshot (not git checkout) so uncommitted ME edits survive.
set -euo pipefail
cd "$(dirname "$0")/.."

OPS=functions/src/d5/compendium/ops.ts
ASSEMBLE=functions/src/d5/compendium/assemble.ts
ACCESS=functions/src/d5/compendium/access.ts
ROUTES=functions/src/http/routes.ts
RULES=firestore.rules
OUT=/tmp/me-m20-mutant.out
PROBE_OK=0
PROBE_TOTAL=0
RESTORE_FILES=""

SNAP=$(mktemp -d)
for f in "$OPS" "$ASSEMBLE" "$ACCESS" "$ROUTES" "$RULES"; do
  mkdir -p "$SNAP/$(dirname "$f")"
  cp "$f" "$SNAP/$f"
done

restore() {
  for f in "$@"; do
    cp "$SNAP/$f" "$f"
  done
}

restore_all() {
  restore "$OPS" "$ASSEMBLE" "$ACCESS" "$ROUTES" "$RULES"
}

trap restore_all EXIT

run_emu_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.compendium.mutant-guards.emu.test.ts -t '${pattern}'"
}

run_rules_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npx vitest run tests/compendium.rules.test.ts -t '${pattern}'"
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
  if ! grep -q 'AssertionError' "$OUT"; then
    echo "FAIL ($label): command failed without AssertionError (exit $code)"
    restore "$RESTORE_FILES"
    exit 1
  fi
  PROBE_OK=$((PROBE_OK + 1))
  echo "OK ($label): AssertionError kill with mutant (expected)"
  restore "$RESTORE_FILES"
}

preflight_emulators() {
  local label="$1"
  shift
  local log
  log=$(mktemp)
  if npx firebase emulators:exec --only auth,firestore --project demo-sikander "$@" >"$log" 2>&1; then
    if ! grep -qE 'Tests[[:space:]]+[0-9]+ passed' "$log"; then
      echo "FAIL: $label (no tests passed; likely a skipped -t pattern)"
      grep -E 'Test Files|Tests ' "$log" | head -10 || true
      rm -f "$log"
      return 1
    fi
    rm -f "$log"
    return 0
  fi
  echo "FAIL: $label"
  grep -E 'FAIL[[:space:]]|× |AssertionError|Test Files|Tests:' "$log" | head -30 || true
  echo "--- last lines ---"
  tail -25 "$log"
  rm -f "$log"
  return 1
}

echo "Preflight: mutant guard tests on clean tree (must pass before any mutant)..."
preflight_emulators "emulator mutant guards (functions/test/d5.compendium.mutant-guards.emu.test.ts)" \
  "npm --prefix functions test -- test/d5.compendium.mutant-guards.emu.test.ts -t 'mutant'" \
  || exit 1
preflight_emulators "withdraw rebuild (functions/test/d5.compendium.emu.test.ts)" \
  "npm --prefix functions test -- test/d5.compendium.emu.test.ts -t 'withdrawing a privileged citation'" \
  || exit 1
preflight_emulators "rules 12+ authorities (tests/compendium.rules.test.ts)" \
  "npx vitest run tests/compendium.rules.test.ts -t 'stored maxCitationClassification'" \
  || exit 1
preflight_emulators "rules parent-upgraded version (tests/compendium.rules.test.ts)" \
  "npx vitest run tests/compendium.rules.test.ts -t 'denies a version whose parent was upgraded'" \
  || exit 1
preflight_emulators "rules parent-max-only version (tests/compendium.rules.test.ts)" \
  "npx vitest run tests/compendium.rules.test.ts -t 'denies a version whose parent max was upgraded'" \
  || exit 1
preflight_emulators "rules parent-missing-max version (tests/compendium.rules.test.ts)" \
  "npx vitest run tests/compendium.rules.test.ts -t 'denies a version whose parent max was stripped'" \
  || exit 1
preflight_emulators "rules missing parent version (tests/compendium.rules.test.ts)" \
  "npx vitest run tests/compendium.rules.test.ts -t 'denies a version whose parent is missing'" \
  || exit 1
echo "Preflight OK."

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/requireClearedCompendium(loaded.data, caller) \/\/ m20-clearance-get/\/\/ mutant-filter-get/' "$OPS"
fail_guard "mutant-filter-get" run_emu_guard "mutant filter-get guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/requireClearedCompendium(loaded.data, caller) \/\/ m20-clearance-list/\/\/ mutant-filter-list/' "$OPS"
fail_guard "mutant-filter-list" run_emu_guard "mutant filter-list guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/requireClearedCompendium(loaded.data, caller) \/\/ m20-clearance-export/\/\/ mutant-filter-export/' "$OPS"
fail_guard "mutant-filter-export" run_emu_guard "mutant filter-export guard"

RESTORE_FILES=$ACCESS
restore "$ACCESS"
sed -i 's/new HttpError(404, "not_found") \/\/ m20-404/new HttpError(403, "forbidden")/' "$ACCESS"
fail_guard "mutant-404-not-403" run_emu_guard "mutant 404-not-403 guard"

RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i 's/redactReplay: true, revalidateReplay: true }), \/\/ m20-redact-replay/redactReplay: false, revalidateReplay: true }),/' "$ROUTES"
fail_guard "mutant-redactReplay" run_emu_guard "mutant redactReplay guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/storedClass = neverLower(neverLower(live.classification, liveMax), computed) \/\/ m20-never-lower/storedClass = computed/' "$OPS"
fail_guard "mutant-never-lower" run_emu_guard "mutant never-lower guard"

RESTORE_FILES=$ASSEMBLE
restore "$ASSEMBLE"
sed -i 's/return maxClassification(floor, FAIL_CLOSED_UNRESOLVED)/return priorMax ?? "public"/' "$ASSEMBLE"
fail_guard "mutant-unresolved-row" run_emu_guard "mutant unresolved-row guard"

RESTORE_FILES=$RULES
restore "$RULES"
sed -i "/match \/compendiums\/{id}/,/allow create, update, delete: if false;/ s/ && compendiumCitationMaxCleared(resource.data)//" "$RULES"
fail_guard "mutant-rules-stored-max" run_rules_guard "stored maxCitationClassification"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (!isKnownClassification(row.classification) || !withinClearance(row.classification, caller.clearanceLevel)) continue \/\/ m20-clearance-list-row//' "$OPS"
fail_guard "mutant-list-row-class" run_emu_guard "mutant list-row-class guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (isKnownClassification(row.maxCitationClassification) && !withinClearance(row.maxCitationClassification, caller.clearanceLevel)) continue \/\/ m20-clearance-list-row-max//' "$OPS"
fail_guard "mutant-list-row-max" run_emu_guard "mutant list-row-max guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (Array.isArray(row.authorities) && row.authorities.length > 0 && !isKnownClassification(row.maxCitationClassification)) continue \/\/ m20-list-row-max//' "$OPS"
fail_guard "mutant-list-row-missing-max" run_emu_guard "mutant list-row-missing-max guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (hasAuthorities && !isKnownClassification(maxCit)) throw notFound() \/\/ m20-require-max//' "$OPS"
fail_guard "mutant-require-max" run_emu_guard "mutant require-max guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (!withinClearance(data.classification, callerClearance)) continue \/\/ m20-pin-clearance//' "$OPS"
fail_guard "mutant-pin-clearance" run_emu_guard "mutant pin-clearance guard"

RESTORE_FILES=$RULES
restore "$RULES"
sed -i 's/ && cleared(parent.classification)//' "$RULES"
fail_guard "mutant-parent-cleared" run_rules_guard "denies a version whose parent was upgraded"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (label && !withinClearance(label, caller.clearanceLevel)) continue \/\/ m20-removed-live//' "$OPS"
fail_guard "mutant-removed-live" run_emu_guard "mutant removed-live guard"

RESTORE_FILES=$RULES
restore "$RULES"
sed -i 's/ && exists(\/databases\/$(database)\/documents\/compendiums\/$(resource.data.compendiumId))//' "$RULES"
sed -i 's/ && parentCompendiumReadable(get(\/databases\/$(database)\/documents\/compendiums\/$(resource.data.compendiumId)).data)//' "$RULES"
fail_guard "mutant-parent-missing" run_rules_guard "denies a version whose parent is missing"

RESTORE_FILES=$RULES
restore "$RULES"
sed -i 's/ && compendiumCitationMaxCleared(parent)//' "$RULES"
fail_guard "mutant-parent-max" run_rules_guard "denies a version whose parent max was upgraded"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/const citation = citationBare(stringOrNull(rec.citation)) \/\/ m20-strip-marker/const citation = stringOrNull(rec.citation)/' "$OPS"
fail_guard "mutant-x7-strip-marker" run_emu_guard "mutant x7 strip-marker guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/else live = unresolvableRowLabel(stored) \/\/ m20-removed-unresolved/else if (corpusId) live = unresolvableRowLabel(stored)/' "$OPS"
fail_guard "mutant-x8-removed-unresolved" run_emu_guard "mutant x8 removed-unresolved guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (live) return live \/\/ m20-removed-bare//' "$OPS"
fail_guard "mutant-x9-removed-bare" run_emu_guard "mutant x9 removed-bare guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/await liveAuthorities(parentAuth, caller) \/\/ m20-list-live-auth//' "$OPS"
fail_guard "mutant-y11-list-live-auth" run_emu_guard "mutant y11 list-live-auth guard"

RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/const view = await presentCompendium(id, loaded.data, caller) \/\/ m20-export-present/const view = viewFromRow(id, loaded.data)/' "$OPS"
fail_guard "mutant-y14-export-present" run_emu_guard "mutant y14 export-present guard"

echo "All ${PROBE_OK}/${PROBE_TOTAL} ME mutant probes killed via AssertionError."
