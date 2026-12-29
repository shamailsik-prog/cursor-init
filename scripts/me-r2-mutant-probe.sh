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

echo "Preflight: mutant guard tests on clean tree (must pass before any mutant)..."
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npm --prefix functions test -- test/d5.research.mutant-guards.emu.test.ts -t 'mutant'" \
  || { echo "FAIL: emulator mutant guards failed on clean tree"; exit 1; }
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npx vitest run tests/research-workspace.rules.test.ts -t 'mutant'" \
  || { echo "FAIL: rules mutant guards failed on clean tree"; exit 1; }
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
sed -i '258s/if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue/if (detail === null) continue/' "$OPS"
fail_guard "mutant-3-session-filter" run_emu_guard "mutant 3 guard"

# 4 — saveResearchSession reuse clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '680s/if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()/\/\/ mutant-4 disabled/' "$OPS"
fail_guard "mutant-4-save-reuse-clearance" run_emu_guard "mutant 4 guard"

# 5 — matterClassification clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '430s/if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()/\/\/ mutant-5 disabled/' "$OPS"
fail_guard "mutant-5-matter-classification" run_emu_guard "mutant 5 guard"

# MC-N1 — monotonic: skip stored citation labels on in-force rows
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '169s/const stored = labelFromStoredCitationRow(row)/const stored = null \/\/ mutant-MC-N1/' "$OPS"
fail_guard "mutant-MC-N1-monotonic-stored-inforce" run_emu_guard "mutant MC-N1 guard"

# MC-N2 — monotonic: skip removed rows in classification loop
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '166s/for (const list of \[note.citationsInForce, note.removed\])/for (const list of [note.citationsInForce])/' "$OPS"
fail_guard "mutant-MC-N2-monotonic-removed" run_emu_guard "mutant MC-N2 guard"

# MC-N3 — monotonic: skip corpus id aggregate loop
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '140s/const live = await corpusLabelUnchecked(corpusId)/const live = null \/\/ mutant-MC-N3/' "$OPS"
fail_guard "mutant-MC-N3-monotonic-corpus-ids" run_emu_guard "mutant MC-N3 guard"

# Filter — clearance check disabled (get, list, run-create, run-repeat HTTP paths)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '502s/if (withinClearance(effective, caller.clearanceLevel)) out.push(row)/out.push(row)/' "$OPS"
fail_guard "mutant-filter-http-paths" run_emu_filter_guards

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