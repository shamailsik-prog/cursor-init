#!/usr/bin/env bash
# ME R6: apply one mutant, run killing test(s), require AssertionError, revert. Prints a markdown table row per mutant.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
OPS="$ROOT/functions/src/d5/argumentOps.ts"
DRAFT="$ROOT/services/d5-1/argumentDraft.ts"
RULES_TEST="$ROOT/tests/research-workspace.rules.test.ts"
FS_RULES="$ROOT/firestore.rules"
unset OPENAI_API_KEY ANTHROPIC_API_KEY

emu() {
  local title="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.arguments.mutant-guards.emu.test.ts -t '$title'" 2>&1
}

rules() {
  local title="$1"
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npx vitest run tests/research-workspace.rules.test.ts -t '$title'" 2>&1
}

unit() {
  local title="$1"
  npm run test:unit -- tests/d5-1.argument-draft.test.ts -t "$title" 2>&1
}

run_mutant() {
  local id="$1"
  shift
  local test_label="$1"
  shift
  echo "=== $id ==="
  git checkout -- "$OPS" "$DRAFT" "$FS_RULES" 2>/dev/null || true
  "$@"
  set +e
  local out
  if [[ "$test_label" == rules:* ]]; then
    out="$(rules "${test_label#rules:}")"
  elif [[ "$test_label" == unit:* ]]; then
    out="$(unit "${test_label#unit:}")"
  else
    out="$(emu "$test_label")"
  fi
  local ec=$?
  set -e
  git checkout -- "$OPS" "$DRAFT" "$FS_RULES"
  if [[ $ec -eq 0 ]]; then
    echo "ROW|$id|FAIL|test passed with mutant (mutant survived)"
    return 1
  fi
  if echo "$out" | rg -q "AssertionError|expected .* to|assertFails|toThrow|FAIL.*assert"; then
    echo "ROW|$id|KILL|AssertionError"
  else
    echo "ROW|$id|INCONCLUSIVE|exit $ec (no AssertionError in output)"
    echo "$out" | tail -20
  fi
}

echo "| Mutant | Mutation site | Killing test | Result |"
echo "|--------|---------------|--------------|--------|"

run_mutant M09 "mutant R19-M09 guard" \
  sed -i '/me-mutant:R19-M09/,+3 s/if (decision.allow) return/return \/\/ mutant-M09/' "$OPS" || true

run_mutant M14 "mutant R19-M14 guard" \
  sed -i '/me-mutant:R19-M12V/a\  return true; \/\/ mutant-M12V' "$OPS" || true

run_mutant M30-rules "rules:mutant R19-M30 guard" \
  sed -i 's/&& argumentSetDocReadable(get(\/databases\/$(database)\/documents\/argument_sets\/$(resource.data.setId)).data)/ \&\& true \/\/ mutant-M30-rules/' "$FS_RULES" || true

run_mutant M30-backend "mutant R19-M30 guard" \
  sed -i '/me-mutant:R19-M30/,+1 s/if (!parentSnap.exists || !row)/if (false \&\& (!parentSnap.exists || !row))/' "$OPS" || true

run_mutant M34 "mutant R19-M34 guard" \
  sed -i '/me-mutant:R19-M34/,+1 s/for (const point of points)/for (const point of []) \/\/ mutant-M34/' "$OPS" || true

run_mutant M36 "mutant R19-M36 guard" \
  sed -i '/me-mutant:R19-M36/,+1 s/await assertPointsClearance(caller, nextGrounded)/\/\/ mutant-M36/' "$OPS" || true

run_mutant M40prop "fabricated alone" \
  sed -i '/me-mutant:R19-M40prop/,+3 s/if (typeof/if (false \&\& typeof/' "$DRAFT" && \
  sed -i '/me-mutant:R19-M40strip/a\  return true; // mutant-M40strip' "$DRAFT" && \
  sed -i 's/{ includeProposition: scanProposition }/{ includeProposition: false }/' "$DRAFT" || true

run_mutant M40 "mutant R19-M40 guard" \
  sed -i '/me-mutant:R19-M40/,+1 s/if (matterIds.length > 3) throw bad()/if (false \&\& matterIds.length > 3) throw bad()/' "$OPS" || true

run_mutant M42 "mutant R19-M42 guard" \
  sed -i '/me-mutant:R19-M42/,+12 s/const treatment = fabricated ? "UNVERIFIED" : auth.treatment/const treatment = auth.treatment \/\/ mutant-M42/' "$DRAFT" || true

run_mutant M44 "mutant R19-M44 guard" \
  sed -i 's/assertArgumentSetStoredLabels(data)/void data \/\/ mutant-M44/' "$OPS" || true