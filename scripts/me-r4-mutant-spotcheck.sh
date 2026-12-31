#!/usr/bin/env bash
# Spot-check ME R4 mutant list only; each must fail with AssertionError.
set -euo pipefail
cd "$(dirname "$0")/.."
OPS=functions/src/d5/argumentOps.ts
DRAFT=services/d5-1/argumentDraft.ts
RULES=firestore.rules
OUT=/tmp/me-r4-spot.out

one() {
  local label="$1"
  shift
  : >"$OUT"
  set +e
  "$@" >"$OUT" 2>&1
  local code=$?
  set -e
  if [[ $code -eq 0 ]]; then
    echo "$label FAIL (guard passed with mutant)"
    return 1
  fi
  if grep -qE 'error TS[0-9]+|SyntaxError|Transform failed' "$OUT"; then
    echo "$label FAIL (compile/syntax, exit $code)"
    return 1
  fi
  if ! grep -q 'AssertionError' "$OUT"; then
    echo "$label FAIL (no AssertionError, exit $code)"
    return 1
  fi
  echo "$label OK (AssertionError)"
}

emu() {
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npm --prefix functions test -- test/d5.arguments.mutant-guards.emu.test.ts -t '$1'" </dev/null
}

rules() {
  npx firebase emulators:exec --only auth,firestore --project demo-sikander \
    "npx vitest run tests/research-workspace.rules.test.ts -t '$1'" </dev/null
}

run_mutant() {
  local id="$1"
  shift
  git checkout -- "$OPS" "$DRAFT" "$RULES" 2>/dev/null || true
  "$@"
}

echo "ME R4 mutant spot-check (clean guards preflight)..."
emu "mutant R19-M09 guard" >/dev/null
emu "mutant R19-M11 guard" >/dev/null
emu "mutant R19-M12 guard" >/dev/null
emu "mutant R19-M13 guard" >/dev/null
emu "mutant R19-M15 guard" >/dev/null
emu "mutant R19-M18 guard" >/dev/null
emu "listArgumentSetVersions requires parent" >/dev/null
emu "mutant R19-M36 guard" >/dev/null
emu "mutant R19-M40 guard" >/dev/null
emu "mutant R19-M41 guard" >/dev/null
emu "mutant R19-M42 guard" >/dev/null
emu "mutant R19-M44 guard" >/dev/null
rules "parent argument_set is missing" >/dev/null

run_mutant M09 sed -i '/me-mutant:R19-M09/,+3 s/if (decision.allow) return/return \/\/ mutant-M09/' "$OPS"
one M09 emu "mutant R19-M09 guard" || true
git checkout -- "$OPS"

run_mutant M11 sed -i '/me-mutant:R19-M11/,+1 s/if (!withinClearance/if (false \&\& !withinClearance/' "$OPS"
one M11 emu "mutant R19-M11 guard" || true
git checkout -- "$OPS"

run_mutant M12 sed -i '/me-mutant:R19-M12b/,+1 s/throw notFound()/return \/\/ mutant-M12/' "$OPS"
one M12 emu "mutant R19-M12 guard" || true
git checkout -- "$OPS"

run_mutant M14 sed -i '/me-mutant:R19-M14/,+1 s/return true/return false \/\/ mutant-M14/' "$OPS"
one M14 emu "mutant R19-M13 guard" || true
git checkout -- "$OPS"

run_mutant M15 sed -i '/me-mutant:R19-M15/,+1 s/if (row.noteId !== noteId) throw notFound()/if (false \&\& row.noteId !== noteId) throw notFound()/' "$OPS"
one M15 emu "mutant R19-M15 guard" || true
git checkout -- "$OPS"

run_mutant M18 sed -i '/me-mutant:R19-M18/,+1 s/await assertCanSeeSet(caller, row)/void 0 \/\/ mutant-M18/' "$OPS"
one M18 emu "mutant R19-M18 guard" || true
git checkout -- "$OPS"

run_mutant M30-backend sed -i '/me-mutant:R19-M30/,+1 s/if (!parentSnap.exists || !row)/if (false \&\& (!parentSnap.exists || !row))/' "$OPS"
one M30-backend emu "listArgumentSetVersions requires parent" || true
git checkout -- "$OPS"

run_mutant M30-rules sed -i '/argument_set_versions/,+8 s/&& exists(\/databases\/\$(database)\/documents\/argument_sets\/\$(resource.data.setId))/ \&\& true \/\/ mutant-M30-rules/' "$RULES"
one M30-rules rules "parent argument_set is missing" || true
git checkout -- "$RULES"

run_mutant M36 sed -i '/me-mutant:R19-M36/,+1 s/await assertPointsClearance(caller, nextGrounded)/\/\/ mutant-M36/' "$OPS"
one M36 emu "mutant R19-M36 guard" || true
git checkout -- "$OPS"

run_mutant M40 sed -i '/me-mutant:R19-M40/,+1 s/if (matterIds.length > 3) throw bad()/if (false \&\& matterIds.length > 3) throw bad()/' "$OPS"
one M40 emu "mutant R19-M40 guard" || true
git checkout -- "$OPS"

run_mutant M41 sed -i '/me-mutant:R19-M41/,+1 s/const points = softenPointsForRead(parsePoints(row.points), ctx)/const points = parsePoints(row.points) \/\/ mutant-M41/' "$OPS"
one M41 emu "mutant R19-M41 guard" || true
git checkout -- "$OPS"

run_mutant M42 sed -i '/me-mutant:R19-M42/,+12 s/const treatment = fabricated ? "UNVERIFIED" : auth.treatment/const treatment = auth.treatment \/\/ mutant-M42/' "$DRAFT"
one M42 emu "mutant R19-M42 guard" || true
git checkout -- "$DRAFT"

run_mutant M44 sed -i 's/assertArgumentSetStoredLabels(data)/void data \/\/ mutant-M44/' "$OPS"
one M44 emu "mutant R19-M44 guard" || true
git checkout -- "$OPS"

echo "ME R4 spot-check finished."