#!/usr/bin/env bash
# ME R2: apply each surviving mutant and expect the paired guard test to fail.
set -euo pipefail
cd "$(dirname "$0")/.."
RUN_EMU='npx firebase emulators:exec --only auth,firestore --project demo-sikander "npm --prefix functions test --"'
RUN_RULES='npx firebase emulators:exec --only auth,firestore --project demo-sikander "npx vitest run tests/research-workspace.rules.test.ts"'

fail_guard() {
  local label="$1"
  shift
  if "$@" >/tmp/me-r2-mutant.out 2>&1; then
    echo "FAIL ($label): guard still passed with mutant enabled"
    tail -20 /tmp/me-r2-mutant.out
    return 1
  fi
  echo "OK ($label): guard failed with mutant (expected)"
}

# 1 createResearchNote replay recheck
sed -i 's/post(`${D5_RESEARCH}\/createResearchNote`, createResearchNoteOp, { revalidateReplay: true })/post(`${D5_RESEARCH}\/createResearchNote`, createResearchNoteOp, { revalidateReplay: false })/' functions/src/http/routes.ts
fail_guard mutant-1 bash -c "$RUN_EMU test/d5.research.mutant-guards.emu.test.ts -t 'mutant 1'"
git checkout -- functions/src/http/routes.ts

# 2 clarify redaction / replay
sed -i 's/post(`${D5_RESEARCH}\/clarifyProposition`, clarifyPropositionOp, { redactReplay: true, revalidateReplay: true })/post(`${D5_RESEARCH}\/clarifyProposition`, clarifyPropositionOp, { redactReplay: false, revalidateReplay: false })/' functions/src/http/routes.ts
fail_guard mutant-2 bash -c "$RUN_EMU test/d5.research.mutant-guards.emu.test.ts -t 'mutant 2'"
git checkout -- functions/src/http/routes.ts

# 3 session clearance filter
sed -i 's/if (detail === null || !visibleTo(caller.clearanceLevel, detail.classification)) continue/if (detail === null) continue/' functions/src/d5/researchOps.ts
fail_guard mutant-3 bash -c "$RUN_EMU test/d5.research.mutant-guards.emu.test.ts -t 'mutant 3'"
git checkout -- functions/src/d5/researchOps.ts

# 4 no-matter replay stored-label (save reused clearance)
sed -i 's/if (!withinClearance(storedClass, caller.clearanceLevel)) throw notFound()/\/\/ mutant-4/' functions/src/d5/researchOps.ts
fail_guard mutant-4 bash -c "$RUN_EMU test/d5.research.mutant-guards.emu.test.ts -t 'mutant 4'"
git checkout -- functions/src/d5/researchOps.ts

# 5 matterClassification clearance
sed -i 's/if (!withinClearance(data.classification, caller.clearanceLevel)) throw notFound()/\/\/ mutant-5/' functions/src/d5/researchOps.ts
fail_guard mutant-5 bash -c "$RUN_EMU test/d5.research.mutant-guards.emu.test.ts -t 'mutant 5'"
git checkout -- functions/src/d5/researchOps.ts

# 6 rules no-matter notes firm-wide
sed -i 's/|| (mids is list && mids.size() == 0 && resource.data.createdBy == request.auth.uid)/|| (mids is list \&\& mids.size() == 0)/' firestore.rules
fail_guard mutant-6 bash -c "$RUN_RULES -t 'mutant 6'"
git checkout -- firestore.rules

# 7 rules no-matter subscriptions firm-wide
sed -i 's/(resource.data.matterId == null && resource.data.createdBy == request.auth.uid)/(resource.data.matterId == null)/' firestore.rules
fail_guard mutant-7 bash -c "$RUN_RULES -t 'mutant 7'"
git checkout -- firestore.rules

# 8 rules subscription matter gate dropped
sed -i 's/|| (resource.data.matterId != null && researchMatterGate(resource.data.matterId))//' firestore.rules
fail_guard mutant-8 bash -c "$RUN_RULES -t 'mutant 8'"
git checkout -- firestore.rules

echo "All ME R2 mutant probes behaved as expected."