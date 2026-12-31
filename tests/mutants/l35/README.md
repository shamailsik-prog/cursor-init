# L3.5 mutant campaign

Patches are applied with `git apply tests/mutants/l35/<id>.patch`, the named suite is run under the Auth/Firestore emulators, then production files are restored. Observed output is in `observed/`.

| Patch | Change | Suite / test | Result | Observed |
| --- | --- | --- | --- | --- |
| `C1.patch` | skip `withinClearance` in `loadJudgmentForCaller` | `functions/test/l35.unreported.emu.test.ts` `maps above-clearance...` | killed | `AssertionError: promise resolved "{ …(15) }"` (limitedPartner get of firm-wide privileged) |
| `P1.patch` | drop partner-only firm-wide write | same file `requires explicit firm scope...` | killed | `AssertionError: promise resolved "{ …(5) }"` (associate firm-wide upload 200) |
| `F1.patch` | unknown export format defaults to pdf | same file `unknown export format...` | killed | `AssertionError: promise resolved "{ …(9) }"` (`format: "pdf"`) |
| `S1.patch` | skip present `matterId === null` on firm upload | same file `requires explicit firm scope...` | killed | `AssertionError: promise resolved "{ …(5) }"` (omitted matterId upload 200) |
| `M1.patch` | skip `activeMember` in `scopeAllows` | same file `treats canonical membership...` | killed | `AssertionError: promise resolved "{ …(15) }"` (`active:false` still returned content) |
| `R1.patch` | `unreportedKindOk` uses `!= 'url'` | `tests/l35-unreported.rules.test.ts` `partner gets a firm-wide...` | killed | `AssertionError: promise resolved "DocumentSnapshot{ …(7) }"` (empty kind get succeeded) |
| `H1.patch` | skip `loadJudgmentForCaller` on upload/export replay | same emu file `upload and export replay 404 after a live judgment-label raise...` | killed | `AssertionError: expected 200 to be 404` |
| `D1.patch` | unwire `unreportedReplayHook` | same test as H1 | killed | `AssertionError: expected 200 to be 404` |
| `D2.patch` | skip judgment load and membership on replay | same emu file `upload replay 404 when membership is present but active is not true` | killed | `AssertionError: expected 200 to be 404` |
| `F3.patch` | skip clearance in `searchUnreported` | same emu file `search omits a firm-wide privileged row...` | killed | `AssertionError: expected false to be true` |
| `E2.patch` | unknown kind defaults to paste | same emu file `unknown kind is 400 invalid_query...` | killed | `AssertionError: promise resolved "{ …(5) }"` (`kind: "html"` uploaded) |
| `G4.patch` | skip `source === unreported` on get | same emu file `get of a row whose source is reported...` | killed | `AssertionError: promise resolved "{ …(15) }"` |
| `A3.patch` | membership `get('active', true) != false` | rules `treats membership active 'yes' or null as not active` | killed | `AssertionError: promise resolved "DocumentSnapshot{ …(7) }"` |
| `B1.patch` | skip stored-label clearance in rules | rules `denies a stored privileged label on a confidential matter` | killed | `AssertionError: promise resolved "DocumentSnapshot{ …(7) }"` |
| `L1.patch` | `effectiveJudgmentLabel` returns stored only | same emu file `folds the live matter label on get for a caller who can still read` | killed | `AssertionError: expected 'confidential' to be 'privileged'` |
| `N4.patch` | unsigned last-scanned id as cursor at the cap | same emu file `encrypted cursor may hold a last-scanned hidden id...` | killed | `AssertionError: expected true to be false` (privileged id in decoded cursor) |
| `N5.patch` | skip `startAfter` on a scan cursor | same emu file `encrypted cursor may hold...` resume | killed | `AssertionError: expected false to be true` (resume did not reach the row after the cap) |
| `OP7.patch` | GCM tag compare uses `===` instead of `timingSafeEqual` | `functions/test/l35.unreported.unit.test.ts` `opens a server-issued cursor after comparing equal-length tag buffers` | killed | `AssertionError: expected [Function] to not throw` (valid cursor refused) |
