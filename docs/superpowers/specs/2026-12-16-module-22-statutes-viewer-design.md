# Module 22 — Statutes Viewer (Layer 19)

Date: 2026-12-16. Branch: `cursor/statutes-viewer-12b0`. Owner autonomy: this design is the builder's
ruling under the architecture spec; it was not held for a separate approval.

## What this slice is

D5-2 Library, application-side. Lawyers browse statutes from the connected corpus. The viewer never
scrapes, never writes the corpus, and never invents section text.

Governing spec: `docs/architecture/SIKANDER_AI_Architecture_Set_v19.txt` Module 22, Layer 19 L19.7 /
L19.10 / Test 16, and L17.1 `getSection(as_at)`.

## Decisions

1. **Read path.** Functions routes under `/api/d5/library/` call a corpus-reader adapter
   (`corpus_reader` on Annex A views `v_statute`, `v_statute_section`, `v_statute_section_version`,
   `v_instrument`, plus the other 001 views that role already holds). Same env shape as F05
   (`SIKANDER_CORPUS_READER_URL`), with optional `SIKANDER_CORPUS_LIBRARY_READER_URL` when the
   gate login is `corpus_authority_reader` and cannot see `v_statute*`.
2. **No Postgres migration.** Layer 19's `statute_node` table is not in Annex A DDL and this slice
   does not add 014. The Act > Part > Chapter > Section > sub-section tree is derived in process
   from `statute` + `statute_section.chapter` + `section_number`. Structural node ids are prefixed
   `node:` so they cannot be confused with corpus UUIDs. Empty Part/Chapter levels are omitted,
   not filled with invented labels that look like law.
3. **Missing versions stay missing.** `getSection(?asAt=)` returns `{ status: "missing", reason }`
   with no `text` when the corpus has no covering version, unusable confidence, or no history.
   The console renders that state. It never substitutes current text or a model paraphrase.
4. **Permission.** Viewer GETs use the existing generic action `research` (intern and client denied).
   Pinning a section to a matter uses the same action with that matter id.
5. **Firestore.** `statute_pins/{id}` is firm+matter scoped, written only by Cloud Functions, readable
   by staff members of the matter who are cleared for the row and the matter. Tenant isolation is
   `firmId` plus membership, same claims as the rest of Phase 0.
6. **Out of this slice.** Citation viewer, research notes, advisory mode, WhatsApp `/statutes`,
   L17.11 side panel embed, corpus `statute_node` harvest, and cases-citing-the-section. Those stay
   with their owners.

## Routes

- `GET /api/d5/library/searchStatutes` — act name / short name, and/or section number / title / text
- `GET /api/d5/library/getStatute` — one act and its derived tree
- `GET /api/d5/library/getSection` — section + versions; `asAt` selects the covering version
- `GET /api/d5/library/getAmendments` — version trail with amending instrument
- `GET /api/d5/library/diffSectionVersions` — word-level diff of two corpus versions. An absent version is 404 `version_missing`. A version that exists but is unusable (low confidence) is HTTP 200 `{ status: "missing", reason: "unusable_confidence" }` with no text, matching getSection.
- `POST /api/d5/library/pinStatuteSection` — pin a corpus section id to a matter

## Tests

Unit (tree, diff, as-at missing). Rules emulator (`statute_pins`). Functions emulator with an
injected library (Test 16 shape, synthetic 2099 text only). Playwright on `/practice/statutes`.
Postgres adapter tests run only with `F05_AUTHORITY_SUITE=1`.
