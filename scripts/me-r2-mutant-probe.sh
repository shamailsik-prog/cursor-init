#!/usr/bin/env bash
# ME R2: one anchored mutant per guard; each paired test must fail when its mutant is applied.
set -euo pipefail
cd "$(dirname "$0")/.."

ROUTES=functions/src/http/routes.ts
IDEM=functions/src/http/idempotency.ts
OPS=functions/src/d5/researchOps.ts
RULES=firestore.rules

RUN_EMU=(npx firebase emulators:exec --only auth,firestore --project demo-sikander
  "npm --prefix functions test -- test/d5.research.mutant-guards.emu.test.ts -t")
RUN_RULES=(npx firebase emulators:exec --only auth,firestore --project demo-sikander
  "npx vitest run tests/research-workspace.rules.test.ts -t")

restore() {
  git checkout -- "$@"
}

fail_guard() {
  local label="$1"
  shift
  if "$@" >/tmp/me-r2-mutant.out 2>&1; then
    echo "FAIL ($label): guard still passed with mutant enabled"
    tail -30 /tmp/me-r2-mutant.out
    restore "$RESTORE_FILES"
    return 1
  fi
  echo "OK ($label): guard failed with mutant (expected)"
  restore "$RESTORE_FILES"
}

# 1 — createResearchNote replay recheck (routes.ts revalidateReplay)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '360s/revalidateReplay: true/revalidateReplay: false/' "$ROUTES"
fail_guard "mutant-1-revalidate-create" "${RUN_EMU[@]}" "'mutant 1 guard'"

# N1 — clarify stored replay redaction (routes.ts:359 redactReplay only)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '359s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-N1-clarify-redact" "${RUN_EMU[@]}" "'mutant N1 guard'"

# N2 — no-matter stored classification on replay (idempotency.ts:406)
RESTORE_FILES=$IDEM
restore "$IDEM"
sed -i '406s/return "clearance"/return "replay"/' "$IDEM"
fail_guard "mutant-N2-replay-stored-class" "${RUN_EMU[@]}" "'mutant N2 guard'"

# 3 — session clearance filter (researchOps resolveSessionItems)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '219s/if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue/if (detail === null) continue/' "$OPS"
fail_guard "mutant-3-session-filter" "${RUN_EMU[@]}" "'mutant 3 guard'"

# 4 — saveResearchSession reuse clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '636s/if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()/\/\/ mutant-4 disabled/' "$OPS"
fail_guard "mutant-4-save-reuse-clearance" "${RUN_EMU[@]}" "'mutant 4 guard'"

# 5 — matterClassification clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '391s/if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()/\/\/ mutant-5 disabled/' "$OPS"
fail_guard "mutant-5-matter-classification" "${RUN_EMU[@]}" "'mutant 5 guard'"

# 6 — rules: no-matter notes firm-wide (researchNoteReadable owner check)
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1104s/&& resource.data.createdBy == request.auth.uid//' "$RULES"
fail_guard "mutant-6-rules-notes" "${RUN_RULES[@]}" "'mutant 6 guard'"

# 7 — rules: no-matter subscriptions owner-scoped
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1155s/&& resource.data.createdBy == request.auth.uid//' "$RULES"
fail_guard "mutant-7-rules-subscriptions" "${RUN_RULES[@]}" "'mutant 7 guard'"

# 8 — rules: subscription matter gate
RESTORE_FILES=$RULES
restore "$RULES"
sed -i '1156s/|| (resource.data.matterId != null && researchMatterGate(resource.data.matterId))//' "$RULES"
fail_guard "mutant-8-rules-sub-matter" "${RUN_RULES[@]}" "'mutant 8 guard'"

echo "All 8 ME R2 mutant probes behaved as expected (including N1 and N2)."