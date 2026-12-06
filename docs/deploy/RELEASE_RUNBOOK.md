# Release runbook (F32 deploy contract)

Operators run this before promoting Functions to staging or production. Live deploy steps are **NOT DEMONSTRATED** in CI.

## Ordered steps

1. **terraform apply stage 1** — `infra/terraform`: service accounts, IAM, Firestore database import, alert policies. infra/terraform does **not** enable APIs. The operator enables the manifest `apis` list by hand, and `ci_gates/check_deploy_drift.py` checks that list against the enabled-services snapshot. Use `-var project_id=PROJECT_ID -var oncall_email=you@example.com`.
2. **write functions/.env.<projectId> ingress and proxy settings** — edit the deploy env file Firebase reads at deploy time (`functions/.env.PROJECT_ID`). Set `SIKANDER_INGRESS_SETTINGS` and `TRUSTED_PROXY_HOPS` to the values your environment policy requires (staging/production use GCLB ingress with at least one trusted proxy hop). In the same file, set SIKANDER_CONSOLE_ALLOWED_ORIGINS on the Functions deploy env: a comma-separated list of exact browser origins (scheme, host and port only; no path and no wildcard). Staging's list includes the Vercel alias the console is served from. A deployed runtime with this unset allows no cross-origin browser call. The emulator and local dev, when it is unset, allow loopback origins only (`localhost`, `127.0.0.1`, `[::1]`). The console sends a bearer token, not cookies, so the function does not send `Access-Control-Allow-Credentials`. Firebase reads this file when the functions are deployed, so a later change is picked up only on the next functions deploy. Do not generate this file from the manifest; it must reflect what you will deploy.
3. **bash scripts/deploy-preflight.sh --profile staging|production --project-id PROJECT_ID** — `PROJECT_ID` must match the manifest `environments.<profile>.gcpProjectId` (staging and production use different GCP projects). Builds the bundle and runs the static and bundle deploy-contract gate against `functions/.env.PROJECT_ID` only.
4. **firebase deploy** — after preflight passes. Before this deploy publishes `firestore.rules`, stamp classification onto legacy `matter_members`, `follow_ups` and `intimation_register` rows from their matter. `npm run backfill:restricted-row-labels` is dry-run by default and idempotent: it writes a label only where the row has none, the matter is in the same firm, and the matter already has a classification. Pass `--apply` to write. Run that stamp before these rules. After the deploy, a `matter_members` list that does not constrain classification is denied, and a list that constrains classification does not return an unlabeled row. This change does not run the script. Use the stock `firebase-tools` pinned in this repo (15.36, and 15.38 behaves the same). Do not deploy with a privately patched CLI. Preflight has already rejected a bare `sikander-functions@` service account on the bundle. This deploy publishes `firestore.rules` (`firebase.json` `firestore.rules`). Document-derived rows take matter scope from the current `documents/{id}.matterId` when the copy's own `matterId` is null (`copiedDocumentMatterId` in `firestore.rules`). Confirm that function is in the `firestore.rules` of the commit you deploy before this step. Deploying the functions bundle with an older rules file, or deploying these rules without the convert backfill, leaves a converted document's workflow row readable as loose vault.
5. **terraform apply stage 2** — infra/terraform in this repo has **no** load-balancer resource. The GCLB front end is operator-built and NOT DEMONSTRATED. The operator builds that front end after the `api` Cloud Run service exists.
6. **set SIKANDER_FUNCTIONS_API_BASE_URL and NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL on Vercel** — both are the external HTTPS URL of the load balancer, never a `run.app` or `cloudfunctions.net` URL once ingress is restricted. The server variable is what the Next process uses to forward. The public variable is what the browser bundle inlines; the console calls the Functions `api` on that origin.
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
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Web client project id. Required on Vercel production and preview. Must equal each set `FIREBASE_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT`, and `GCLOUD_PROJECT`. A missing value or a mismatch fails that build and client init. The demo project is only for an explicit local dev/test process or the Auth emulator. |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Web client API key. Required on Vercel production and preview. A missing value fails that build and client init. The demo key is only for an explicit local dev/test process or the Auth emulator. Not a server credential. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Key-file path. Not usable on Vercel (no file). Used on a host that has the file, ahead of Application Default Credentials and behind `FIREBASE_SERVICE_ACCOUNT_JSON`. |
| `SIKANDER_AUTH_MODE` | Unset or `firebase`. `insecure-dev` is refused when `VERCEL` or `VERCEL_ENV` is set. |
| `SIKANDER_FUNCTIONS_API_BASE_URL` | External HTTPS URL of the load balancer (step 6). Server-side forwarder. |
| `NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL` | Same load balancer URL (step 6). Next inlines it into the browser console, which calls the Functions `api` on that origin. |
| `SIKANDER_CONSOLE_ALLOWED_ORIGINS` | Not a Vercel variable. Set on the Functions deploy env (step 2), before `firebase deploy`: comma-separated exact browser origins. Unset on a deployed runtime allows no cross-origin browser. |
| `SIKANDER_CORPUS_RESEARCH_READER_URL` | Research-reader DSN, `sslmode=verify-full` (step 7). Sensitive. |
| `SIKANDER_CORPUS_RESEARCH_READER_CA` | PEM CA for that DSN (step 7). Sensitive. |
| `SIKANDER_CORPUS_MAX_STALENESS_HOURS` | Research-reader staleness bound (step 7). |

## Runtime service account (scheduled functions)

Cloud Scheduler rejects a service account that is not a full email. `firebase-tools` 15.36 and 15.38 copy the function's `serviceAccount` straight into the scheduler job's `oidcToken.serviceAccountEmail`. They still expand a trailing `@` for the Cloud Function resource (`formatServiceAccount`) and for an invoker list (`getInvokerMembers`). They do not expand it for the scheduler job (`jobFromEndpoint`). A shorthand `sikander-functions@` makes every scheduled function's job upsert return HTTP 400.

The functions bundle therefore sets every function's runtime service account to `sikander-functions@<projectId>.iam.gserviceaccount.com`. The project id is chosen when a function is declared, not hardcoded to one project, and that declaration throws rather than guessing. `npm run build` only loads the route table (`functions/src/http/routes.ts`) to reject a duplicate path, and that load does not declare a function and does not need a project. Loading the deploy bundle does:

1. `SIKANDER_DEPLOY_PROFILE` `staging` or `production` uses that profile's `gcpProjectId`. If `GCLOUD_PROJECT`, `GOOGLE_CLOUD_PROJECT` or `FIREBASE_CONFIG.projectId` names a different project, the module throws.
2. `local`, `dev`, `development` and `test` are emulator profiles. They do not name a project. The email comes from `GCLOUD_PROJECT`, then `GOOGLE_CLOUD_PROJECT`, then `FIREBASE_CONFIG.projectId`.
3. Any other profile value throws. So does a process with no project at all. The bundle does not emit `{{ params.PROJECT_ID }}`.

`firebase deploy` sets `GCLOUD_PROJECT` to the project being deployed before loading the code, and `functions/.env.<projectId>` sets `SIKANDER_DEPLOY_PROFILE` to that project's profile. Those two must name the same project. The emulator project `demo-sikander` loads `functions/.env.demo-sikander`, whose profile is `local`, so the baked account is `sikander-functions@demo-sikander.iam.gserviceaccount.com` and not the staging account. Preflight fails if any function's `serviceAccountEmail` is still the bare shorthand or is not the full email for the selected profile. The same resolver is on scheduled (`onSchedule`), HTTPS, task-queue and Eventarc functions because they all spread `RUNTIME_DEFAULTS`. `jobWorker`'s invoker list may stay the shorthand: the CLI still expands invokers.

The account must already exist in the deploy project (terraform stage 1) before `firebase deploy`. The emulator does not call Cloud Scheduler and does not require the account to exist locally.

## Post-deploy verification (read-only)

After the ordered steps, the operator follows [DEPLOY_VERIFICATION_RUNBOOK.md](DEPLOY_VERIFICATION_RUNBOOK.md). That runbook is read-only. Live steps stay **NOT DEMONSTRATED**.

## Contract alerts

- `deploy.contract_violation` — unsafe ingress/proxy combination or missing required env at Functions load; fix `SIKANDER_INGRESS_SETTINGS` and `TRUSTED_PROXY_HOPS` in `functions/.env.<projectId>` before redeploying.

## Registered ERROR log events (Cloud Monitoring)

`deploy.contract_violation`, `p1.reservation_exceeded`, `p1.usage_log_failed`, `p1.receipt_record_failed`, `p1.overhead_learned`, `p1.overhead_anomaly`, `p1.reconcile_failed`, `p1.reconcile_quarantined`, `p1.reconcile_failure_uncounted`, `p1.reconcile_pass_failed`, `autoconfirm.backlog_stale`, `job.deadLettered`, `audit.outbox_backlog_stale`, `audit.outbox_dead_lettered`, `audit.outbox_row_dead_lettered`, `audit.outbox_reconcile_failed`, `audit.outbox_sweep_failed`.

See also `functions/src/p1/README.md` and `functions/src/p2/README.md` for operator detail on P1 and job runtime alerts.
