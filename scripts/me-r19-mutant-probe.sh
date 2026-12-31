#!/usr/bin/env bash
# ME Module 19: one anchored mutant per guard; guard must fail with AssertionError only.
set -euo pipefail
cd "$(dirname "$0")/.."

ROUTES=functions/src/http/routes.ts
IDEM=functions/src/http/idempotency.ts
OPS=functions/src/d5/argumentOps.ts
DRAFT=services/d5-1/argumentDraft.ts
RULES=firestore.rules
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

run_unit_guard() {
  local pattern="$1"
  npx vitest run tests/d5-1.argument-draft.test.ts -t "${pattern}"
}

run_rules_guard() {
  local pattern="$1"
  npx vitest run tests/research-workspace.rules.test.ts -t "${pattern}"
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
  echo "OK ($label): assertion failure with mutant (expected)"
  restore "$RESTORE_FILES"
}

if ! git diff --quiet -- "$ROUTES" "$IDEM" "$OPS" "$DRAFT" functions/test/d5.arguments.mutant-guards.emu.test.ts tests/d5-1.argument-draft.test.ts; then
  echo "FAIL: mutant probe requires clean tree for target files (commit or stash first)"
  exit 1
fi

echo "Preflight: Module 19 mutant guards on clean tree..."
npx firebase emulators:exec --only auth,firestore --project demo-sikander \
  "npm --prefix functions test -- test/d5.arguments.mutant-guards.emu.test.ts -t 'mutant'" \
  || exit 1
npx vitest run tests/d5-1.argument-draft.test.ts -t 'mutant' || exit 1
echo "Preflight OK."

# R19-N1 — stored replay must redact (routes redactReplay on generateArguments)
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/generateArguments/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-N1-generate-redact" run_emu_guard "mutant R19-N1 guard"

# R19-N2 — replay clearance refusal as 404
RESTORE_FILES=$IDEM
restore "$IDEM"
sed -i 's/scope.replayAccessDeniedAsNotFound === true/false/' "$IDEM"
fail_guard "mutant-R19-N2-replay-clearance-404" run_emu_guard "mutant R19-N2 guard"

# R19-N3 — updateArgumentPoint replay redacts
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/updateArgumentPoint/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-N3-update-redact" run_emu_guard "mutant R19-N3 guard"

# R19-F1 — get/list/export clearance gate
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F1/,+1 s/if (!withinClearance/if (false \&\& !withinClearance/' "$OPS"
fail_guard "mutant-R19-F1-clearance-gate" run_emu_guard "mutant R19-F1 guard"

# R19-F2 — cross-firm hides as 404 not 403
RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/if (data.firmId !== caller.firmId) throw notFound()/if (data.firmId !== caller.firmId) throw new HttpError(403, "forbidden")/' "$OPS"
fail_guard "mutant-R19-F2-not-found-not-403" run_emu_guard "mutant R19-F2 guard"

# R19-F3 — fail-closed unlabeled sets with points
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F3/,+2 s/return FAIL_CLOSED_LABEL/return "confidential" \/\/ mutant-R19-F3/' "$OPS"
fail_guard "mutant-R19-F3-fail-closed-label" run_emu_guard "mutant R19-F3 guard"

# R19-F4 — combined citation label must not trust stale stored only
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F4/,+1 s/return maxClassification(...parts)/return stored !== null ? stored : FAIL_CLOSED_LABEL \/\/ mutant-R19-F4/' "$OPS"
fail_guard "mutant-R19-F4-combined-citation-label" run_emu_guard "mutant R19-F4 guard"

# R19-F5 — monotonic classification on regenerate
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F5/,+3 s/if (isKnownClassification(prior.classification)) parts.push(prior.classification)/if (false) void prior \/\/ mutant-R19-F5a/' "$OPS"
sed -i '/me-mutant:R19-F5/,+3 s/if (isClassification(prior.maxCitationClassification)) parts.push(prior.maxCitationClassification)/if (false) void prior \/\/ mutant-R19-F5b/' "$OPS"
fail_guard "mutant-R19-F5-monotonic-classification" run_emu_guard "mutant R19-F5 guard"

# R19-F6 — per-authority clearance on export
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F6/{n;s/await assertPointsClearance(caller, points)/void 0 \/\/ mutant-R19-F6/}' "$OPS"
fail_guard "mutant-R19-F6-export-clearance" run_emu_guard "mutant R19-F6 guard"

# R19-F7 — per-version clearance
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F7/,+1 s/if (!withinClearance/if (false \&\& !withinClearance/' "$OPS"
fail_guard "mutant-R19-F7-version-clearance" run_emu_guard "mutant R19-F7 guard"

# R19-F8 — grounding on edit
RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/const nextGrounded = applyGrounding(next, groundingCtx)/const nextGrounded = next \/\/ mutant-R19-F8/' "$OPS"
fail_guard "mutant-R19-F8-edit-grounding" run_emu_guard "mutant R19-F8 guard"

# D19-1 — unanchored reporter body
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i 's/throw new Error("grounding: unanchored reporter citation in point body")/return points \/\/ mutant-D19-1/' "$DRAFT"
fail_guard "mutant-D19-1-unanchored-body" run_unit_guard "mutant D19-1 guard"

# D19-2 — fabricated corpus
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i 's/throw new Error(`grounding: fabricated corpus id ${auth.corpusId}`)/continue \/\/ mutant-D19-2/' "$DRAFT"
fail_guard "mutant-D19-2-fabricated-corpus" run_unit_guard "mutant D19-2 guard"

# D19-3 — export markdown sections
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i 's/lines.push(`## ${kind.replace("_", " ")}`)/\/\/ mutant-D19-3 section header/' "$DRAFT"
fail_guard "mutant-D19-3-export-sections" run_unit_guard "mutant D19-3 guard"

# D19-4 — enforce grounded passes through
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/export function assertGroundedArgumentPoints/,/^}/ s/enforceGroundedArgumentPoints(points, ctx)/void 0 \/\/ mutant-D19-4/' "$DRAFT"
fail_guard "mutant-D19-4-assert-grounded" run_unit_guard "mutant D19-4 guard"

# D19-5 — body cites anchored reporter without authorities
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:D19-5/,+12 s/throw new Error("grounding: body cites reporters without authorities")/void 0 \/\/ mutant-D19-5/' "$DRAFT"
fail_guard "mutant-D19-5-body-without-authorities" run_unit_guard "mutant D19-5 guard"

# M02 — counter replay redact
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/generateCounter/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-M02-counter-redact" run_emu_guard "mutant R19-M02 guard"

# M03 — rebuttal replay redact
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/generateRebuttal/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-M03-rebuttal-redact" run_emu_guard "mutant R19-M03 guard"

# M04 — export replay redact
RESTORE_FILES=$ROUTES
restore "$ROUTES"
sed -i '/exportArgumentSet/,+4 s/redactReplay: true/redactReplay: false/' "$ROUTES"
fail_guard "mutant-R19-M04-export-redact" run_emu_guard "mutant R19-M04 guard"

# M09 — requireResearch bypass
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M09/,+3 s/if (decision.allow) return/return \/\/ mutant-M09/' "$OPS"
fail_guard "mutant-R19-M09-require-research" run_emu_guard "mutant R19-M09 guard"

# M11 — assertCanSeeSet clearance bypass
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M11/,+1 s/if (!withinClearance/if (false \&\& !withinClearance/' "$OPS"
fail_guard "mutant-R19-M11-assert-see-set-clearance" run_emu_guard "mutant R19-M11 guard"

# M12 — assertCanSeeSet matter membership bypass
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M12b/,+1 s/throw notFound()/return \/\/ mutant-M12/' "$OPS"
fail_guard "mutant-R19-M12-assert-see-set-member" run_emu_guard "mutant R19-M12 guard"

# M12V — visibleNote matter membership bypass
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M12V/a\  return true; \/\/ mutant-M12V' "$OPS"
fail_guard "mutant-R19-M12V-visible-note" run_emu_guard "mutant R19-M12V guard"

# M14 — same visibleNote membership bypass as M12V (audit names M14)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M12V/a\  return true; \/\/ mutant-M12V' "$OPS"
fail_guard "mutant-R19-M14-visible-note-member" run_emu_guard "mutant R19-M14 guard"

# M20 — classification label drops prior on regenerate (F5)
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-F5/,+1 s/if (isKnownClassification(prior.classification)) parts.push(prior.classification)/\/\/ mutant-M20 prior label dropped/' "$OPS"
fail_guard "mutant-R19-M20-label-prior" run_emu_guard "mutant R19-F5 guard"

# M25 — export includes rejected points
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M25/,+1 s/p.status !== "rejected"/true \/\/ mutant-M25/' "$DRAFT"
fail_guard "mutant-R19-M25-export-rejected" run_unit_guard "mutant R19-M25 guard"

# M26 — missing locator tolerated
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M26/,+3 s/throw new Error(`grounding: missing locator on ${auth.corpusId}`)/continue \/\/ mutant-M26/' "$DRAFT"
fail_guard "mutant-R19-M26-missing-locator" run_unit_guard "mutant R19-M26 guard"

# M27 — mergePoints allows duplicate ids
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M27/,+1 s/if (ids.has(p.pointId)) continue/if (false \&\& ids.has(p.pointId)) continue/' "$DRAFT"
fail_guard "mutant-R19-M27-merge-dup" run_unit_guard "mutant R19-M27 guard"

# M28 — silent use of OVERRULED authority
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M28/,+1 s/return treatmentAlert/return false \/\/ mutant-M28/' "$DRAFT"
fail_guard "mutant-R19-M28-treatment-flag" run_unit_guard "mutant R19-M28 guard"

# M33 — locator folded into citation anchors
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M33/,+1 s/const norm = normaliseCitation/if (typeof raw === "string") anchors.add(raw.trim()); const norm = normaliseCitation/' "$DRAFT"
fail_guard "mutant-R19-M33-locator-anchor" run_unit_guard "mutant R19-M33 guard"

# M18 — update skips assertCanSeeSet
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M18/,+1 s/await assertCanSeeSet(caller, row)/void 0 \/\/ mutant-M18/' "$OPS"
fail_guard "mutant-R19-M18-update-see-set" run_emu_guard "mutant R19-M18 guard"

# M23 — version writes public classification
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M23/,+1 s/classification: labels.classification/classification: "public" \/\/ mutant-M23/' "$OPS"
fail_guard "mutant-R19-M23-write-version" run_emu_guard "mutant R19-M23 guard"

# M30 — backend versions without parent check
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M30/,+1 s/if (!parentSnap.exists || !row)/if (false \&\& (!parentSnap.exists || !row))/' "$OPS"
fail_guard "mutant-R19-M30-version-parent-backend" run_emu_guard "mutant R19-M30 guard"

# M30 rules — drop parent argumentSetDocReadable on version reads
RESTORE_FILES=$RULES
restore "$RULES"
sed -i 's/&& argumentSetDocReadable(get(\/databases\/$(database)\/documents\/argument_sets\/$(resource.data.setId)).data)/ \&\& true \/\/ mutant-M30-rules/' "$RULES"
fail_guard "mutant-R19-M30-rules-version-parent" run_rules_guard "mutant R19-M30 guard"

# M40prop — proposition corpus gate on write
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M40prop/,+3 s/if (typeof/if (false \&\& typeof/' "$DRAFT"
sed -i '/me-mutant:R19-M40strip/a\  return true; // mutant-M40strip' "$DRAFT"
sed -i 's/{ includeProposition: scanProposition }/{ includeProposition: false }/' "$DRAFT"
fail_guard "mutant-R19-M40prop-proposition" run_emu_guard "ungrounded cite (fabricated alone)"

# M36 — update points clearance after commit
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M36/,+1 s/await assertPointsClearance(caller, nextGrounded)/\/\/ mutant-M36/' "$OPS"
fail_guard "mutant-R19-M36-update-clearance-order" run_emu_guard "mutant R19-M36 guard"

# M40 — fourth matter silently capped
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M40/,+1 s/if (matterIds.length > 3) throw bad()/if (false \&\& matterIds.length > 3) throw bad()/' "$OPS"
fail_guard "mutant-R19-M40-matter-cap" run_emu_guard "mutant R19-M40 guard"

# M41 — get skips softenPointsForRead
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M41/,+1 s/const points = softenPointsForRead(parsePoints(row.points), ctx)/const points = parsePoints(row.points) \/\/ mutant-M41/' "$OPS"
fail_guard "mutant-R19-M41-soften-on-read" run_emu_guard "mutant R19-M41 guard"

# M42 — soften leaves VERIFIED on bad citations
RESTORE_FILES=$DRAFT
restore "$DRAFT"
sed -i '/me-mutant:R19-M42/,+12 s/const treatment = fabricated ? "UNVERIFIED" : auth.treatment/const treatment = auth.treatment \/\/ mutant-M42/' "$DRAFT"
fail_guard "mutant-R19-M42-soften-authority" run_emu_guard "mutant R19-M42 guard"

# M44 — stored labels check skipped
RESTORE_FILES=$OPS
restore "$OPS"
sed -i 's/assertArgumentSetStoredLabels(data)/void data \/\/ mutant-M44/' "$OPS"
fail_guard "mutant-R19-M44-stored-labels" run_emu_guard "mutant R19-M44 guard"

# M13 — canSeeNote clearance bypass
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M13/,+1 s/if (!withinClearance(noteEffectiveClassification(note), caller.clearanceLevel)) return false/if (false \&\& !withinClearance(noteEffectiveClassification(note), caller.clearanceLevel)) return false/' "$OPS"
fail_guard "mutant-R19-M13-can-see-note-clearance" run_emu_guard "mutant R19-M13 guard"

# M15 — noteId mismatch ignored on get
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M15/,+1 s/if (row.noteId !== noteId) throw notFound()/if (false \&\& row.noteId !== noteId) throw notFound()/' "$OPS"
fail_guard "mutant-R19-M15-note-id-mismatch" run_emu_guard "mutant R19-M15 guard"

# M34 — get skips points re-check
RESTORE_FILES=$OPS
restore "$OPS"
sed -i '/me-mutant:R19-M34/,+1 s/for (const point of points)/for (const point of []) \/\/ mutant-M34/' "$OPS"
fail_guard "mutant-R19-M34-get-points-clearance" run_emu_guard "mutant R19-M34 guard"

echo "ME R19 mutant probe: ${PROBE_OK}/${PROBE_TOTAL} assertion kills."