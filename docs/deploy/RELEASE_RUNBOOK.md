# Release runbook (F32 deploy contract)

Operators run this before promoting Functions to staging or production. Live deploy steps are **NOT DEMONSTRATED** in CI.

## Ordered steps

1. **terraform apply stage 1** — `infra/terraform`: service accounts, IAM, Firestore database import, alert policies. infra/terraform does **not** enable APIs. The operator enables the manifest `apis` list by hand, and `ci_gates/check_deploy_drift.py` checks that list against the enabled-services snapshot. Use `-var project_id=PROJECT_ID -var oncall_email=you@example.com`.
2. **write functions/.env.<projectId> ingress and proxy settings** — edit the deploy env file Firebase reads at deploy time (`functions/.env.PROJECT_ID`). Set `SIKANDER_INGRESS_SETTINGS` and `TRUSTED_PROXY_HOPS` to the values your environment policy requires (staging/production use GCLB ingress with at least one trusted proxy hop). Do not generate this file from the manifest; it must reflect what you will deploy.
3. **bash scripts/deploy-preflight.sh --profile staging|production --project-id PROJECT_ID** — `PROJECT_ID` must match the manifest `environments.<profile>.gcpProjectId` (staging and production use different GCP projects). Builds the bundle and runs the static and bundle deploy-contract gate against `functions/.env.PROJECT_ID` only.
4. **firebase deploy** — after preflight passes.
5. **terraform apply stage 2** — infra/terraform in this repo has **no** load-balancer resource. The GCLB front end is operator-built and NOT DEMONSTRATED. The operator builds that front end after the `api` Cloud Run service exists.
6. **set SIKANDER_FUNCTIONS_API_BASE_URL on Vercel** — the external HTTPS URL of the load balancer, never a `run.app` or `cloudfunctions.net` URL once ingress is restricted.
7. **set the research corpus reader secrets on Vercel** — audit FA-D5-003 (`infra/deploy-manifest.json` `next.corpusResearch`). The corpus database must have Annex A **001, 003-008** (15 routines) applied by `15-apply-annex-a.sh` (fresh volume) or `scripts/rotate_postgres_password.sh` (existing volume) before `20-provision-roles.sh`, which refuses otherwise. Then create a login that is a member of `corpus_research_reader` and `corpus_clients` only (`corpus_service/README.md`, "The research reader login"). On Vercel set `SIKANDER_CORPUS_RESEARCH_READER_URL` (its DSN, `sslmode=verify-full`), `SIKANDER_CORPUS_RESEARCH_READER_CA` (the PEM CA) and `SIKANDER_CORPUS_MAX_STALENESS_HOURS`; leave `SIKANDER_RESEARCH_CORPUS` unset. Without them WhatsApp `/research` answers 503 `corpus_unavailable`.
8. **set FIREBASE_SERVICE_ACCOUNT_JSON on Vercel** — the Next.js runtime has no file to point `GOOGLE_APPLICATION_CREDENTIALS` at, so authenticated routes answer 503 `auth not configured` until this is set. Store the runtime service-account JSON (or its base64) as a sensitive environment variable on the Next.js project. Use a least-privilege runtime service account, never the deployer key. The JSON `type` must be `service_account`, and `project_id`, `client_email` and `private_key` must be non-empty. A blank or unparsable value is the same 503 and does not fall through to a key file or Application Default Credentials. Leave `FIREBASE_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT` and `GCLOUD_PROJECT` unset unless each equals that `project_id`. A whitespace-only value is unset. A different non-blank value is the same 503, not an override. The 503 body is `auth not configured` and does not name the variable. Do not use a `NEXT_PUBLIC_` name. Leave `SIKANDER_AUTH_MODE` unset or `firebase`; `insecure-dev` stays refused on Vercel.

## Next.js environment on Vercel

Sensitive values live in the Vercel project environment, not in the tree and not in `functions/.env`.

| Variable | Role |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Firebase Admin credential for the Next.js server. The full service-account JSON, or base64 of that JSON when the value does not start with `{`. `type` must be `service_account`. Sensitive. Least-privilege runtime service account, never the deployer key. Unset: fall through to the key-file path, then Application Default Credentials. Present but blank or unparsable, or a non-blank `FIREBASE_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT`, or `GCLOUD_PROJECT` that differs from `project_id`: 503 `auth not configured`. The body does not name the variable, and the value is never logged. |
| `FIREBASE_PROJECT_ID` | Firebase project id when the service-account JSON is unset. When the JSON is set, leave this unset unless it equals `project_id`. A whitespace-only value is unset. A different non-blank value is 503, not an override. |
| `GOOGLE_CLOUD_PROJECT` | Same agreement rule as `FIREBASE_PROJECT_ID` when the service-account JSON is set. Leave it unset unless it equals `project_id`. |
| `GCLOUD_PROJECT` | Same agreement rule as `FIREBASE_PROJECT_ID` when the service-account JSON is set. Leave it unset unless it equals `project_id`. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Key-file path. Not usable on Vercel (no file). Used on a host that has the file, ahead of Application Default Credentials and behind `FIREBASE_SERVICE_ACCOUNT_JSON`. |
| `SIKANDER_AUTH_MODE` | Unset or `firebase`. `insecure-dev` is refused when `VERCEL` or `VERCEL_ENV` is set. |
| `SIKANDER_FUNCTIONS_API_BASE_URL` | External HTTPS URL of the load balancer (step 6). |
| `SIKANDER_CORPUS_RESEARCH_READER_URL` | Research-reader DSN, `sslmode=verify-full` (step 7). Sensitive. |
| `SIKANDER_CORPUS_RESEARCH_READER_CA` | PEM CA for that DSN (step 7). Sensitive. |
| `SIKANDER_CORPUS_MAX_STALENESS_HOURS` | Research-reader staleness bound (step 7). |

## Post-deploy verification (read-only)

After the ordered steps, the operator follows [DEPLOY_VERIFICATION_RUNBOOK.md](DEPLOY_VERIFICATION_RUNBOOK.md). That runbook is read-only. Live steps stay **NOT DEMONSTRATED**.

## Contract alerts

- `deploy.contract_violation` — unsafe ingress/proxy combination or missing required env at Functions load; fix `SIKANDER_INGRESS_SETTINGS` and `TRUSTED_PROXY_HOPS` in `functions/.env.<projectId>` before redeploying.

## Registered ERROR log events (Cloud Monitoring)

`deploy.contract_violation`, `p1.reservation_exceeded`, `p1.usage_log_failed`, `p1.receipt_record_failed`, `p1.overhead_learned`, `p1.overhead_anomaly`, `p1.reconcile_failed`, `p1.reconcile_quarantined`, `p1.reconcile_failure_uncounted`, `p1.reconcile_pass_failed`, `autoconfirm.backlog_stale`, `job.deadLettered`, `audit.outbox_backlog_stale`, `audit.outbox_dead_lettered`, `audit.outbox_row_dead_lettered`, `audit.outbox_reconcile_failed`, `audit.outbox_sweep_failed`.

See also `functions/src/p1/README.md` and `functions/src/p2/README.md` for operator detail on P1 and job runtime alerts.
