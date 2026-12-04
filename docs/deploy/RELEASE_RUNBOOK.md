# Release runbook (F32 deploy contract)

Operators run this before promoting Functions to staging or production. Live deploy steps are **NOT DEMONSTRATED** in CI.

## Ordered steps

1. **terraform apply stage 1** — `infra/terraform`: service accounts, IAM, Firestore database import, alert policies. infra/terraform does **not** enable APIs. The operator enables the manifest `apis` list by hand, and `ci_gates/check_deploy_drift.py` checks that list against the enabled-services snapshot. Use `-var project_id=PROJECT_ID -var oncall_email=you@example.com`.
2. **write functions/.env.<projectId> ingress and proxy settings** — edit the deploy env file Firebase reads at deploy time (`functions/.env.PROJECT_ID`). Set `SIKANDER_INGRESS_SETTINGS` and `TRUSTED_PROXY_HOPS` to the values your environment policy requires (staging/production use GCLB ingress with at least one trusted proxy hop). Do not generate this file from the manifest; it must reflect what you will deploy.
3. **bash scripts/deploy-preflight.sh --profile staging|production --project-id PROJECT_ID** — `PROJECT_ID` must match the manifest `environments.<profile>.gcpProjectId` (staging and production use different GCP projects). Builds the bundle and runs the static and bundle deploy-contract gate against `functions/.env.PROJECT_ID` only.
4. **firebase deploy** — after preflight passes. Use the stock `firebase-tools` pinned in this repo (15.36, and 15.38 behaves the same). Do not deploy with a privately patched CLI. Preflight has already rejected a bare `sikander-functions@` service account on the bundle.
5. **terraform apply stage 2** — infra/terraform in this repo has **no** load-balancer resource. The GCLB front end is operator-built and NOT DEMONSTRATED. The operator builds that front end after the `api` Cloud Run service exists.
6. **set SIKANDER_FUNCTIONS_API_BASE_URL on Vercel** — the external HTTPS URL of the load balancer, never a `run.app` or `cloudfunctions.net` URL once ingress is restricted.
7. **set the research corpus reader secrets on Vercel** — audit FA-D5-003 (`infra/deploy-manifest.json` `next.corpusResearch`). The corpus database must have Annex A **001, 003-008** (15 routines) applied by `15-apply-annex-a.sh` (fresh volume) or `scripts/rotate_postgres_password.sh` (existing volume) before `20-provision-roles.sh`, which refuses otherwise. Then create a login that is a member of `corpus_research_reader` and `corpus_clients` only (`corpus_service/README.md`, "The research reader login"). On Vercel set `SIKANDER_CORPUS_RESEARCH_READER_URL` (its DSN, `sslmode=verify-full`), `SIKANDER_CORPUS_RESEARCH_READER_CA` (the PEM CA) and `SIKANDER_CORPUS_MAX_STALENESS_HOURS`; leave `SIKANDER_RESEARCH_CORPUS` unset. Without them WhatsApp `/research` answers 503 `corpus_unavailable`.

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
