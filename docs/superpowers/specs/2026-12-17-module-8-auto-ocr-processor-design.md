# Module 8 Auto-OCR Processor (lawyer-facing slice)

Date: 2026-12-17. Spec: `SIKANDER_AI_Architecture_Set_v19.txt` Module 8 (~1275–1287),
module map ~2452, E-20 ~8706, L17.3 ~6967–6982, provider guard ~8464.

## Decision

Reuse the existing P1/P2 OCR pipeline (`callP1Ocr`, `d3.ocr` jobs, server-written
`ocr_texts`). Add lawyer-facing HTTP routes and console UI. Do not register a
second engine, vendor SDK, or OCR binary.

## Routes (Functions `api` router)

Prefix `/api/d3/ocr` (outside `/api/d1` so pinned D1 counts stay put).

| Route | Method | Purpose |
|---|---|---|
| `getOcrText` | GET | Stored `ocr_texts` row for a document the caller may read |
| `getOcrStatus` | GET | queued / running / done / failed / blocked + reason |
| `listLowConfidenceOcr` | GET | Matter list of low-confidence (and unavailable) OCR |
| `reprocessOcr` | POST | Re-queue through existing `d3.ocr` at higher fidelity where supported |
| `reviewOcr` | POST | Clerk/associate marks a low-confidence result reviewed |

Authorization: `matter.read` via the vault matter/document loaders. Partner,
associate, clerk. Above-clearance and cross-matter are 404 `not_found`. Tenant
from claims, never from the body.

Classification (L17.3): every read checks both the stored `ocr_texts`
classification and the document's current label (same as the `ocr_texts` rules
row). Review and reprocess never lower the stored label. Aggregate is
`max(sources)` before any P1 call.

F09: `reprocessOcr` and `reviewOcr` are `once` with `redactReplay: true`.
Revoke-then-replay tests: first call with key K, then lower clearance and
separately remove membership, replay K → no OCR text returned.

## Pipeline reuse

`reprocessOcr` writes a new complete legacy `jobType: "ocr"` row (new id derived
from firm + document + contentHash + Idempotency-Key) and calls
`acceptLegacyOcrJob`. The original document object is never overwritten. The
engine job payload stays the four F04 keys; higher fidelity is recorded on the
legacy row (`ocrFidelity: "high"`) and passed into `callP1Ocr` / the engine
when supported. The local engine ignores unknown fidelity and does not invent
text.

## Fallback (no allowed/configured provider)

Existing prod-like fail-closed behaviour stays: `provider_unsupported`, no
silent stub. Outside prod-like, `DeterministicLocalOcrEngine` extracts
plain-text and text-layer PDFs; image-only scans stay low-confidence and the
lawyer-facing status is `OCR unavailable - needs review`. Tests use synthetic
generated PDFs/images only.

## UI

Additive edits on matter Documents and Vault screens: OCR status, View OCR
text panel, Re-run OCR, low-confidence review list. Existing nav entries stay.

## Out of scope

Module 11 splitter, Module 17 indexer, L13, Module 39, voice/STT, real vendor
registration, DPA execution, migrations, WhatsApp, CI workflow edits.
