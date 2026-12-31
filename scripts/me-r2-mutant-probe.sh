#!/usr/bin/env bash
# ME R2/R6: one anchored mutant per guard; target test must fail with an assertion (not compile noise).
set -euo pipefail
cd "$(dirname "$0")/.."

ROUTES=functions/src/http/routes.ts
IDEM=functions/src/http/idempotency.ts
OPS=functions/src/d5/researchOps.ts
RULES=firestore.rules
OUT=/tmp/me-r2-mutant.out
PROBE_OK=0
PROBE_TOTAL=0

restore() {
  git checkout -- "$@"
}

run_emu_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.research.mutant-guards.emu.test.ts -t '${pattern}'"
}

run_emu_filter_guards() {
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.research.mutant-guards.emu.test.ts -t 'mutant filter-get guard|mutant filter-list guard|mutant filter-run-create guard|mutant filter-run-repeat guard'"
}

run_rules_guard() {
  local pattern="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npx vitest run tests/research-workspace.rules.test.ts -t '${pattern}'"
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

preflight_emulators() {
  local label="$1"
  shift
  local log
  log=$(mktemp)
  if npx firebase emulators:exec --only auth,firestore --project demo-sikander "$@" >"$log" 2>&1; then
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
preflight_emulators "emulator mutant guards (functions/test/d5.research.mutant-guards.emu.test.ts)" \
  "npm --prefix functions test -- test/d5.research.mutant-guards.emu.test.ts -t 'mutant'" \
  || exit 1
preflight_emulators "rules mutant guards (tests/research-workspace.rules.test.ts)" \
  "npx vitest run tests/research-workspace.rules.test.ts -t 'mutant'" \
  || exit 1
echo "Preflight OK."

# 1 — createResearchNote replay recheck (routes.ts revalidateReplay)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '360s/revalidateReplay: true/revalidateReplay: false/' "$ROUTES"
fail_guard "mutant-1-revalidate-create" run_emu_guard "mutant 1 guard"

# N1 — clarify stored replay redaction (routes.ts:359 redactReplay only)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '359s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-N1-clarify-redact" run_emu_guard "mutant N1 guard"

# N2 — no-matter stored classification on replay (idempotency.ts:406)
RESTORE_FILES=$IDEM
restore "$IDEM"
sed -i '406s/return "clearance"/return "replay"/' "$IDEM"
fail_guard "mutant-N2-replay-stored-class" run_emu_guard "mutant N2 guard"

# 3 — session clearance filter (researchOps resolveSessionItems)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '276s/if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue/if (detail === null) continue/' "$OPS"
fail_guard "mutant-3-session-filter" run_emu_guard "mutant 3 guard"

# 4 — saveResearchSession reuse clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '697s/if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()/\/\/ mutant-4 disabled/' "$OPS"
fail_guard "mutant-4-save-reuse-clearance" run_emu_guard "mutant 4 guard"

# 5 — matterClassification clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '448s/if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()/\/\/ mutant-5 disabled/' "$OPS"
fail_guard "mutant-5-matter-classification" run_emu_guard "mutant 5 guard"

# MC-N1 — monotonic: skip stored citation labels on in-force rows
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '126s/const stored = labelFromStoredCitationRow(row)/const stored = null \/\/ mutant-MC-N1/' "$OPS"
fail_guard "mutant-MC-N1-monotonic-stored-inforce" run_emu_guard "mutant MC-N1 guard"

# MC-N2 — monotonic: skip removed rows in classification loop
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '193s/for (const list of \[note.citationsInForce, note.removed\])/for (const list of [note.citationsInForce])/' "$OPS"
fail_guard "mutant-MC-N2-monotonic-removed" run_emu_guard "mutant MC-N2 guard"

# MC-N3 — monotonic: skip corpus id aggregate loop
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '202s/for (const corpusId of corpusIds)/for (const corpusId of [] as string[])/' "$OPS"
fail_guard "mutant-MC-N3-monotonic-corpus-ids" run_emu_guard "mutant MC-N3 guard"

# Filter — clearance check disabled (get, list, run-create, run-repeat HTTP paths)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '502s/if (withinClearance(effective, caller.clearanceLevel)) out.push(row)/out.push(row)/' "$OPS"
fail_guard "mutant-filter-http-paths" run_emu_filter_guards

# Filter — removed citations not clearance-filtered (noteViewForCaller removed path)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '512s/removed: await filterCitationRowsForCaller(caller, view.removed, data)/removed: view.removed/' "$OPS"
fail_guard "mutant-filter-removed" run_emu_guard "mutant filter-removed guard"

# Version row — false low max on version write
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '997s/maxCitationClassification: nextMaxCitation/maxCitationClassification: "public" as Classification/' "$OPS"
fail_guard "mutant-version-max" run_emu_guard "mutant version-max guard"

# Monotonic — skip current note classification contribution
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '191s/if (isClassification(note.classification)) parts.push(note.classification)/\/\/ mutant-M8-N1-note-label/' "$OPS"
fail_guard "mutant-monotonic-note-label" run_emu_guard "mutant monotonic-note-label guard"

# Unresolved row — drop fail-closed label on withdrawn rows
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '132s/return unresolvableRowLabel(priorNoteMax)/return null/' "$OPS"
fail_guard "mutant-unresolved-row-contrib" run_emu_guard "mutant unresolved-row-contrib guard"

# Corpus id aggregate — drop fail-closed label on withdrawn ids
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '143s/return unresolvableRowLabel(priorNoteMax)/return null/' "$OPS"
fail_guard "mutant-corpus-id-unresolved" run_emu_guard "mutant corpus-id-unresolved guard"

# 6 — rules: no-matter notes firm-wide (researchNoteReadable owner check)
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1114s/ && resource.data.createdBy == request.auth.uid//' "$RULES"
fail_guard "mutant-6-rules-notes" run_rules_guard "mutant 6 guard"

# 7 — rules: no-matter subscriptions owner-scoped
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1168s/ && resource.data.createdBy == request.auth.uid//' "$RULES"
fail_guard "mutant-7-rules-subscriptions" run_rules_guard "mutant 7 guard"

# 8 — rules: subscription matter gate
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1169s/ || (resource.data.matterId != null && researchMatterGate(resource.data.matterId))//' "$RULES"
fail_guard "mutant-8-rules-sub-matter" run_rules_guard "mutant 8 guard"

echo "All ${PROBE_OK}/${PROBE_TOTAL} ME mutant probes killed via assertion failures."