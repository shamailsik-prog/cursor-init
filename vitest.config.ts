import { defineConfig } from "vitest/config"
import path from "node:path"

export default defineConfig({
  test: {
    environment: "node",
    // `pr-phase-claim-gate` spawns many long-lived `git` subprocesses; the default
    // `forks` pool can hit Vitest worker RPC timeouts (`onTaskUpdate`) while tests
    // still pass. Threads pool avoids that false non-zero exit.
    pool: "threads",
    include: ["tests/**/*.test.ts"],
    // Heavy legacy route-wiring tests take 2.5-6.4 s on a loaded machine; the 5 s
    // default flakes on CI runners. 15 s matches functions/vitest.config.ts.
    testTimeout: 15000,
    hookTimeout: 15000,
    // Route handlers fail closed (Firebase auth) unless told otherwise; the
    // unit suite opts into the local-only insecure-dev mode.
    // Legacy chain test files opt into LEGACY_GOVERNANCE_CHAINS (Erratum E-24).
    setupFiles: [
      "tests/setup/auth-mode.ts",
      "tests/setup/document-object-store.ts",
      "tests/setup/legacy-chains.ts",
    ],
    // These suites call initializeTestEnvironment() and require the Firestore
    // emulator. Skip them under a plain `vitest run`; they execute via
    // `npm run test:rules`, which wraps them with `firebase emulators:exec`.
    exclude: [
      ...(process.env.SIKANDER_POSTGRES_URL
        ? []
        : [
            "tests/postgres.ddl.integration.test.ts",
            "tests/probe-fa-data-001.regression.test.ts",
            "tests/fa-data-002.classification-coverage.pg.test.ts",
            "tests/p6.master.pg.test.ts",
            // FA-DATA-002-DEPLOY-001 starts its own Postgres container. It runs with the
            // other Annex A suites through `npm run test:postgres-ddl`, which sets
            // SIKANDER_POSTGRES_URL. A plain `npm run test:unit` does not.
            "tests/fa-data-002-deploy.provisioned.pg.test.ts",
          ]),
      // FA-D5-003: the research corpus e2e (Auth and Firestore emulators + real Postgres + the F19 publication CLI) and
      // its Postgres suite run through `npm run test:fa-d5-003`, which sets FA_D5_003_SUITE=1; then a missing
      // SIKANDER_POSTGRES_URL or emulator fails the run instead of skipping it.
      ...(process.env.FA_D5_003_SUITE === "1"
        ? []
        : [
            "tests/fa-d5-003.research-corpus.e2e.firestore.test.ts",
            "tests/fa-d5-003.corpus-grants.pg.test.ts",
            "tests/fa-d5-003.research-scale.pg.test.ts",
          ]),
      // The S3 vault suites need MinIO (and the e2e also the Auth and Firestore emulators); they run
      // through `npm run test:document-object-s3`.
      ...(process.env.SIKANDER_DOCUMENT_OBJECT_S3_ENDPOINT
        ? []
        : ["tests/f03-document-object-store.s3.integration.test.ts"]),
      ...(process.env.SIKANDER_DOCUMENT_OBJECT_S3_ENDPOINT &&
      process.env.FIRESTORE_EMULATOR_HOST &&
      process.env.FIREBASE_AUTH_EMULATOR_HOST
        ? []
        : ["tests/f03-r2-document-vault.e2e.firestore.test.ts"]),
      ...(process.env.FIRESTORE_EMULATOR_HOST
        ? []
        : [
            "tests/firestore.rules.test.ts",
            "tests/d6-court-presence.rules.firestore.test.ts",
            "tests/firestore.rules.d1-phase2a.test.ts",
            "tests/firestore.rules.d1-phase2b.test.ts",
            "tests/firestore.rules.p1-phase3d.test.ts",
            "tests/firestore.rules.d4-phase4a.test.ts",
            "tests/firestore.rules.d4-contracts.test.ts",
            "tests/firestore.rules.d4-contract-reviews.test.ts",
            "tests/firestore.rules.d5-law-library.test.ts",
            "tests/firestore.rules.d5-statutes.test.ts",
            "tests/persistence.repositories.test.ts",
            "tests/persistence.runtime-mode.test.ts",
            "tests/audit-f01-production-persistence.e2e.test.ts",
            "tests/f03.persistence-rollback.test.ts",
            "tests/f14-document-clearance.firestore.test.ts",
            "tests/f10-durable-idempotency.firestore.test.ts",
            "tests/f10-next-idempotency.e2e.firestore.test.ts",
            "tests/f16-next-output-size.firestore.test.ts",
            "tests/f01-production-identity.e2e.firestore.test.ts",
            "tests/f12-firm-scoped-reads.e2e.firestore.test.ts",
            "tests/f11-audit-outbox.firestore.test.ts",
            "tests/f11-atomic-request-audit.e2e.firestore.test.ts",
            "tests/f18-legacy-ai-path.e2e.firestore.test.ts",
            "tests/f13-canonical-matter-shapes.e2e.firestore.test.ts",
            "tests/f13-reaudit.e2e.firestore.test.ts",
            "tests/f13-slice2.e2e.firestore.test.ts",
            "tests/f13-slice3.e2e.firestore.test.ts",
            "tests/f13-slice5.e2e.firestore.test.ts",
            "tests/f13-003-backfill.e2e.firestore.test.ts",
            "tests/f13-004-documents.e2e.firestore.test.ts",
            "tests/f13-026-documents-firmid.e2e.firestore.test.ts",
            "tests/f13-035-037.e2e.firestore.test.ts",
            "tests/f13-004-reporting-index.e2e.firestore.test.ts",
            "tests/f32-ttl-collections.firestore.test.ts",
            "tests/fa-d4-001-template-analytics.e2e.firestore.test.ts",
            "tests/fa-d4-001-template-analytics.rules.firestore.test.ts",
            "tests/fa-d4-001-template-analytics-backfill.e2e.firestore.test.ts",
            "tests/fa-d4-001-fu1-court-ops-acks.e2e.firestore.test.ts",
            "tests/fa-d4-001-fu1-court-ops-acks.rules.firestore.test.ts",
            "tests/fa-d4-001-fu1-court-ops-acks-backfill.e2e.firestore.test.ts",
            "tests/restricted-row-label-backfill.firestore.test.ts",
            "tests/audit-f02-console-functions-auth.e2e.test.ts",
            "tests/audit-f02-functions-http-emulator.e2e.test.ts",
            "tests/f02-next-authority.e2e.firestore.test.ts",
            "tests/f42-tombstone-next.e2e.firestore.test.ts",
            "tests/firestore.rules.f42-tombstone.test.ts",
            "tests/firestore.rules.e2e-api-002-document-workflow.test.ts",
            "tests/e2e-api-002-document-workflow.two-next.test.ts",
            "tests/pr310_leak_repro.rules.test.ts",
            "tests/pr310-l008-missing-document.rules.test.ts",
            "tests/firestore.rules.pr310-loose-after-convert.test.ts",
            "tests/pr310-convert-rescope.firestore.test.ts",
            "tests/pr310-l017-activity-firm.rules.test.ts",
            "tests/citation-viewer.rules.test.ts",
            "tests/research-workspace.rules.test.ts",
            "tests/compendium.rules.test.ts",
            "tests/d5-internal-discovery.rules.test.ts",
            "tests/knowledge.rules.test.ts",
            "tests/l35-unreported.rules.test.ts",
            "tests/l113-cross-exam.rules.test.ts",
            "tests/matter-index.rules.test.ts",
            "tests/p4-notify.rules.test.ts",
            "tests/l48-dashboard.rules.test.ts",
            "tests/style-learner.rules.test.ts",
            "tests/l111-draft-critique.rules.test.ts",
            "tests/l22-roster.rules.test.ts",
            "tests/d7-trial.rules.test.ts",
            "tests/l112-argument-strategy.rules.test.ts",
            "tests/pr310-e003-resolve-workflow.two-next.test.ts",
            "tests/f42-r1-followup-next.e2e.firestore.test.ts",
            "tests/e2e-api-001-filing-gate.e2e.firestore.test.ts",
            "tests/second-actor-tickets.firestore.test.ts",
            "tests/e2e-auth-001.rules.test.ts",
            "tests/e2e-auth-001b.rules.test.ts",
          ]),
      // E2E-UI-001 builds a production client bundle (`next build`) and drives
      // a browser against `next start`. It is not part of `npm run test:unit`.
      ...(process.env.E2E_UI_001_BUNDLE === "1"
        ? []
        : ["tests/e2e-ui-001.functions-base-url.bundle.test.ts"]),
      // PR306-CI-001: a production Next server and the real Functions emulator
      // on two origins, driven by Playwright. Not part of `npm test`.
      ...(process.env.PR306_CI_001_CORS === "1"
        ? []
        : ["tests/pr306-ci-001.functions-cors.e2e.test.ts"]),
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      // The credential loader imports `server-only`. Node's default condition
      // throws; tests are server code, so resolve the empty server build.
      "server-only": path.resolve(__dirname, "node_modules/next/dist/compiled/server-only/empty.js"),
    },
  },
})
