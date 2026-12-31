# L3.5 mutant campaign

Patches are applied with `git apply tests/mutants/l35/<id>.patch`, the named suite is run under the Auth/Firestore emulators, then `git checkout --` restores production files. Observed output is in `observed/`.

| Patch | Change | Suite / test | Result | Observed |
| --- | --- | --- | --- | --- |
| `C1.patch` | skip `withinClearance` in `loadJudgmentForCaller` | `functions/test/l35.unreported.emu.test.ts` `maps above-clearance...` | killed | `AssertionError: promise resolved "{ …(15) }"` (limitedPartner get of firm-wide privileged) |
| `P1.patch` | drop partner-only firm-wide write | same file `requires explicit firm scope...` | killed | `AssertionError: promise resolved "{ …(5) }"` (associate firm-wide upload 200) |
| `F1.patch` | unknown export format defaults to pdf | same file `unknown export format...` | killed | `AssertionError: promise resolved "{ …(9) }"` (`format: "pdf"`) |
| `S1.patch` | skip present `matterId === null` on firm upload | same file `requires explicit firm scope...` | killed | `AssertionError: promise resolved "{ …(5) }"` (omitted matterId upload 200) |
| `M1.patch` | skip `activeMember` in `scopeAllows` | same file `treats canonical membership...` | killed | `AssertionError: promise resolved "{ …(15) }"` (`active:false` still returned content) |
| `R1.patch` | `unreportedKindOk` uses `!= 'url'` | `tests/l35-unreported.rules.test.ts` `partner gets a firm-wide...` | killed | `AssertionError: promise resolved "DocumentSnapshot{ …(7) }"` (empty kind get succeeded) |
| `L1.patch` | `effectiveJudgmentLabel` returns stored only | same emu file `folds a live matter upgrade...` | survivor | suite passed. Redundant check: `scopeAllows` → `loadMatterLabel` already denies when `rankOf(caller.clearanceLevel) < rankOf(live matter classification)` (`functions/src/d5/compendium/access.ts`). Folding in `effectiveJudgmentLabel` remains; that layer is not removed. |
