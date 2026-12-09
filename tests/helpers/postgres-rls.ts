/**
 * C-03 Postgres row-level security.
 * Runs with the Gate G-0 postgres-ddl job when SIKANDER_POSTGRES_URL is set
 * (Postgres 16 with the vector extension). Outside CI the suite skips when the URL is unset.
 * Local: SIKANDER_POSTGRES_URL=postgresql://USER@127.0.0.1:5432/postgres npm run test:postgres-ddl
 * Synthetic firms only. This file does not print the connection string.
 */
import { spawnSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import pg from "pg"
import { parse as parseConnection } from "pg-connection-string"
import { runWithTenant, withTenantTransaction } from "@/platform/db/tenantSession"
import { createPgMasterStore, type PersistedProposal } from "@/platform/p6/masterStore"

const PROVIDER_KEYS = [
  "AI_GATEWAY_API_KEY",
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_AI_API_KEY",
  "TOGETHER_API_KEY",
  "PERPLEXITY_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPL_AUTH_KEY",
] as const

const SHARED_TABLES = [
  "classification_rank",
  "source_provenance",
  "court",
  "judge",
  "instrument",
  "statute",
  "statute_section",
  "statute_section_version",
  "judgment",
  "judgment_version",
  "citation",
  "treatment",
  "corpus_metadata",
  "corpus_embeddings",
  "judgment_classification_declassify_audit",
  "judgment_declassify_grant",
  "corpus_publication",
  "corpus_publication_item",
  "corpus_publication_grant",
  "corpus_research_term",
  "corpus_research_term_df",
] as const

const FIRM_TABLES = [
  "firm_feature_overrides",
  "firm_decisions_register",
  "idempotency_keys",
  "change_proposals",
  "master_versions",
  "master_knowledge",
] as const

type FirmTable = (typeof FIRM_TABLES)[number]
type SessionRole = "app_runtime" | "app_migrator" | "p6_service" | "corpus_writer" | "rls_app_writer"

const DDL_DIR = path.join(process.cwd(), "postgres", "ddl")

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("refusing unsafe identifier")
  return `"${name}"`
}

function configFor(postgresUrl: string, database: string): pg.ClientConfig {
  const parsed = parseConnection(postgresUrl)
  const port = parsed.port ? Number(parsed.port) : undefined
  return {
    host: parsed.host ?? undefined,
    user: parsed.user ?? undefined,
    password: parsed.password ? parsed.password : undefined,
    port: Number.isFinite(port) ? port : undefined,
    database,
  }
}

function clientFor(postgresUrl: string, database: string): pg.Client {
  return new pg.Client(configFor(postgresUrl, database))
}

function maintenanceDatabase(postgresUrl: string): string {
  return parseConnection(postgresUrl).database || "postgres"
}

export function registerPostgresRlsSuite(postgresUrl: string | undefined): void {
  const suite = postgresUrl ? describe : describe.skip
  const savedKeys = new Map<string, string | undefined>()

  suite("Postgres row-level security (C-03)", () => {
    const database = `rls_${randomBytes(4).toString("hex")}`
    let admin: pg.Client
    const proposalA = randomUUID()
    const proposalB = randomUUID()
    const versionA = randomUUID()
    const versionB = randomUUID()
    const judgmentId = randomUUID()

    beforeAll(async () => {
      for (const name of PROVIDER_KEYS) {
        savedKeys.set(name, process.env[name])
        delete process.env[name]
      }
      const server = clientFor(postgresUrl!, maintenanceDatabase(postgresUrl!))
      await server.connect()
      try {
        await server.query(`CREATE DATABASE ${quoteIdent(database)}`)
      } finally {
        await server.end()
      }
      admin = clientFor(postgresUrl!, database)
      await admin.connect()
      const files = fs.readdirSync(DDL_DIR).filter((name) => name.endsWith(".sql")).sort()
      expect(files.some((name) => name.startsWith("012"))).toBe(false)
      expect(files).toContain("013_row_level_security.sql")
      for (const file of files) {
        await admin.query(fs.readFileSync(path.join(DDL_DIR, file), "utf8"))
      }
      await admin.query(fs.readFileSync(path.join(DDL_DIR, "013_row_level_security.sql"), "utf8"))
      await admin.query(`DO $$ BEGIN
        CREATE ROLE rls_app_writer NOLOGIN;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
      ALTER ROLE rls_app_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
      GRANT SELECT, INSERT, UPDATE ON judgment TO rls_app_writer;
      GRANT SELECT ON classification_rank TO rls_app_writer;`)
      await seed(admin, { proposalA, proposalB, versionA, versionB, judgmentId })
    }, 180_000)

    afterAll(async () => {
      await admin?.end()
      const server = clientFor(postgresUrl!, maintenanceDatabase(postgresUrl!))
      await server.connect()
      try {
        await server.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [database],
        )
        await server.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)}`)
        await server.query("DROP ROLE IF EXISTS rls_app_writer")
      } finally {
        await server.end()
      }
      for (const [name, value] of savedKeys) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    })

    it("enables and forces row security on every application table", async () => {
      const tables = await admin.query<{ relname: string; rls: boolean; forced: boolean }>(
        `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
          ORDER BY c.relname`,
      )
      expect(tables.rows).toHaveLength(28)
      expect(tables.rows.every((row) => row.rls && row.forced)).toBe(true)
      const names = tables.rows.map((row) => row.relname)
      for (const name of [...SHARED_TABLES, "feature_flags", ...FIRM_TABLES]) {
        expect(names).toContain(name)
      }
    })

    it("keeps the runtime role off the owner and off BYPASSRLS", async () => {
      const runtime = await admin.query<{
        rolsuper: boolean
        rolbypassrls: boolean
        rolcanlogin: boolean
        rolcreatedb: boolean
        rolcreaterole: boolean
        rolreplication: boolean
      }>(
        `SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreatedb, rolcreaterole, rolreplication
           FROM pg_roles WHERE rolname = 'app_runtime'`,
      )
      expect(runtime.rows[0]).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcanlogin: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
      })
      const owned = await admin.query<{ relname: string }>(
        `SELECT c.relname
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_roles r ON r.oid = c.relowner
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND r.rolname = 'app_runtime'`,
      )
      expect(owned.rows).toEqual([])
      const platform = await admin.query<{ relname: string; owner: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT c.relname, r.rolname AS owner, r.rolsuper, r.rolbypassrls
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_roles r ON r.oid = c.relowner
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND c.relname = ANY($1::text[])
          ORDER BY c.relname`,
        [["feature_flags", ...FIRM_TABLES]],
      )
      expect(platform.rows).toHaveLength(7)
      for (const row of platform.rows) {
        expect(row.owner).toBe("app_migrator")
        expect(row.rolsuper).toBe(false)
        expect(row.rolbypassrls).toBe(false)
      }
    })

    it("scopes firm tables to the session firm and fails closed when the setting is unset", async () => {
      const visible = await rolled(admin, "app_runtime", async () => {
        await setTenant(admin, "firmA", "userA")
        return countAll(admin, "firm_decisions_register")
      })
      expect(visible).toBe(1)
      const other = await rolled(admin, "app_runtime", async () => {
        await setTenant(admin, "firmB", "userB")
        const rows = await admin.query<{ firm_id: string }>(
          "SELECT firm_id FROM firm_decisions_register ORDER BY firm_id",
        )
        return rows.rows.map((row) => row.firm_id)
      })
      expect(other).toEqual(["firmB"])
      const unset = await rolled(admin, "app_runtime", async () => countAll(admin, "firm_decisions_register"))
      expect(unset).toBe(0)
      const blank = await rolled(admin, "app_runtime", async () => {
        await admin.query(
          "SELECT set_config('app.firm_id', $1, true), set_config('app.user_id', $2, true)",
          ["   ", "userA"],
        )
        return countAll(admin, "firm_decisions_register")
      })
      expect(blank).toBe(0)
      const userUnset = await rolled(admin, "app_runtime", async () => {
        await admin.query(
          "SELECT set_config('app.firm_id', $1, true), set_config('app.user_id', $2, true)",
          ["firmA", ""],
        )
        return countAll(admin, "firm_decisions_register")
      })
      expect(userUnset).toBe(0)
      for (const table of FIRM_TABLES) {
        const seen = await rolled(admin, "app_runtime", async () => {
          await setTenant(admin, "firmA", "userA")
          return countAll(admin, table)
        })
        const total = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)
        expect(`${table}:${seen}`).toBe(`${table}:1`)
        expect(`${table}:${total.rows[0]?.n}`).toBe(`${table}:2`)
      }
    })

    it("refuses a firm A write of a firm B row", async () => {
      await expect(
        rolled(admin, "app_runtime", async () => {
          await setTenant(admin, "firmA", "userA")
          await admin.query(
            `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
             VALUES ('firmB', 'stolen', 'no', DATE '2026-01-01', 'userA')`,
          )
        }),
      ).rejects.toMatchObject({ code: "42501" })
      await expect(
        rolled(admin, "app_runtime", async () => {
          await setTenant(admin, "firmA", "userA")
          await admin.query(
            `UPDATE firm_decisions_register SET firm_id = 'firmB' WHERE firm_id = 'firmA'`,
          )
        }),
      ).rejects.toMatchObject({ code: "42501" })
      const hiddenUpdate = await rolled(admin, "app_runtime", async () => {
        await setTenant(admin, "firmA", "userA")
        const result = await admin.query(
          `UPDATE firm_decisions_register SET decision_value = 'changed' WHERE firm_id = 'firmB'`,
        )
        return result.rowCount
      })
      expect(hiddenUpdate).toBe(0)
      const still = await admin.query<{ decision_value: string }>(
        `SELECT decision_value FROM firm_decisions_register WHERE firm_id = 'firmB'`,
      )
      expect(still.rows[0]?.decision_value).toBe("b-value")
      await expect(
        rolled(admin, "p6_service", async () => {
          await setTenant(admin, "firmA", "userA")
          await admin.query(
            `INSERT INTO change_proposals
               (id, firm_id, source_module, classification, change_class, partition, entry_key, payload, proposed_by, status)
             VALUES ($1, 'firmB', 'rls-test', 'internal', 'cosmetic', 'mutable', 'clause.cross', '{}', 'userA', 'pending')`,
            [randomUUID()],
          )
        }),
      ).rejects.toMatchObject({ code: "42501" })
    })

    it("treats a quoted firm id as a literal, not as SQL", async () => {
      const weird = "firm' OR '1'='1"
      await admin.query(
        `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
         VALUES ($1, 'quoted', 'literal', DATE '2026-01-01', 'userA')`,
        [weird],
      )
      const matched = await rolled(admin, "app_runtime", async () => {
        await admin.query(
          "SELECT set_config('app.firm_id', $1, true), set_config('app.user_id', 'userA', true)",
          [weird],
        )
        return countAll(admin, "firm_decisions_register")
      })
      expect(matched).toBe(1)
      const notMatched = await rolled(admin, "app_runtime", async () => {
        await setTenant(admin, "firmA", "userA")
        const rows = await admin.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM firm_decisions_register WHERE decision_key = 'quoted'",
        )
        return rows.rows[0]?.n
      })
      expect(notMatched).toBe(0)
    })

    it("covers the table owner when the tenant setting is unset", async () => {
      const unset = await rolled(admin, "app_migrator", async () => countAll(admin, "idempotency_keys"))
      expect(unset).toBe(0)
      const oneFirm = await rolled(admin, "app_migrator", async () => {
        await setTenant(admin, "firmA", "userA")
        return countAll(admin, "idempotency_keys")
      })
      expect(oneFirm).toBe(1)
      await expect(
        rolled(admin, "app_migrator", async () => {
          await admin.query(
            `INSERT INTO feature_flags (flag, description, default_enabled, layer)
             VALUES ('RLS_SHOULD_NOT_LAND', 'synthetic', false, 'C03')`,
          )
        }),
      ).rejects.toMatchObject({ code: "42501" })
    })

    it("hides the shared corpus from the runtime role and still lets the corpus writer read it", async () => {
      const seeded = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM classification_rank")
      expect(seeded.rows[0]?.n).toBeGreaterThan(0)
      await admin.query("GRANT SELECT ON classification_rank TO app_runtime")
      let denied = -1
      try {
        denied = await rolled(admin, "app_runtime", async () => {
          await setTenant(admin, "firmA", "userA")
          return countAll(admin, "classification_rank")
        })
      } finally {
        await admin.query("REVOKE SELECT ON classification_rank FROM app_runtime")
      }
      expect(denied).toBe(0)
      const writer = await rolled(admin, "corpus_writer", async () => {
        const rows = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM judgment WHERE id = $1", [
          judgmentId,
        ])
        return rows.rows[0]?.n
      })
      expect(writer).toBe(1)
      await expect(
        rolled(admin, "rls_app_writer", async () => {
          await admin.query("UPDATE judgment SET classification = 'public' WHERE id = $1", [judgmentId])
        }),
      ).rejects.toThrow(/Classification downgrade rejected/)
    })

    it("has no matter key, so no matter-membership policy is installed", async () => {
      const columns = await admin.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name
           FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name ~* 'matter'`,
      )
      expect(columns.rows).toEqual([])
      const matterPolicy = await admin.query<{ polname: string }>(
        `SELECT pol.polname
           FROM pg_policy pol
           JOIN pg_class c ON c.oid = pol.polrelid
          WHERE pg_get_expr(pol.polqual, pol.polrelid) ~* 'matter'
             OR COALESCE(pg_get_expr(pol.polwithcheck, pol.polrelid), '') ~* 'matter'`,
      )
      expect(matterPolicy.rows).toEqual([])
    })

    it("refuses the runtime role every way of turning row security off", async () => {
      for (const sql of [
        "ALTER TABLE firm_decisions_register DISABLE ROW LEVEL SECURITY",
        "ALTER TABLE firm_decisions_register NO FORCE ROW LEVEL SECURITY",
        "DROP POLICY firm_tenant ON firm_decisions_register",
        "ALTER ROLE app_runtime BYPASSRLS",
      ]) {
        await expect(rolled(admin, "app_runtime", async () => admin.query(sql)), sql).rejects.toMatchObject({
          code: "42501",
        })
      }
      await expect(
        rolled(admin, "app_runtime", async () => {
          await admin.query("SET LOCAL row_security = off")
          await setTenant(admin, "firmA", "userA")
          await admin.query("SELECT count(*) FROM firm_decisions_register")
        }),
      ).rejects.toMatchObject({ code: "42501" })
      const still = await admin.query<{ rls: boolean; forced: boolean }>(
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'firm_decisions_register'`,
      )
      expect(still.rows[0]).toEqual({ rls: true, forced: true })
    })

    it("refuses a superuser login before any tenant statement", async () => {
      const pool = new pg.Pool({ ...configFor(postgresUrl!, database), max: 1 })
      try {
        await expect(
          withTenantTransaction(pool, { firmId: "firmA", userId: "userA" }, async () => "ran"),
        ).rejects.toThrow(/superuser or BYPASSRLS/)
        const store = createPgMasterStore(pool)
        await expect(
          runWithTenant({ firmId: "firmA", userId: "userA" }, () => store.insertProposal(proposalRow(randomUUID(), "firmA"))),
        ).rejects.toThrow(/superuser or BYPASSRLS/)
      } finally {
        await pool.end()
      }
    })
  })

  provisionedLoginSuite(postgresUrl, suite)
}

async function setTenant(admin: pg.Client, firmId: string, userId: string): Promise<void> {
  await admin.query("SELECT set_config('app.firm_id', $1, true), set_config('app.user_id', $2, true)", [
    firmId,
    userId,
  ])
}

async function countAll(admin: pg.Client, table: string): Promise<number> {
  const allowed = new Set<string>([...FIRM_TABLES, "classification_rank", "firm_decisions_register"])
  if (!allowed.has(table)) throw new Error("refusing table")
  const result = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)
  return result.rows[0]?.n ?? 0
}

async function rolled<T>(admin: pg.Client, role: SessionRole, fn: () => Promise<T>): Promise<T> {
  await admin.query("BEGIN")
  try {
    if (role === "app_runtime") await admin.query("SET LOCAL ROLE app_runtime")
    else if (role === "app_migrator") await admin.query("SET LOCAL ROLE app_migrator")
    else if (role === "p6_service") await admin.query("SET LOCAL ROLE p6_service")
    else if (role === "corpus_writer") await admin.query("SET LOCAL ROLE corpus_writer")
    else await admin.query("SET LOCAL ROLE rls_app_writer")
    const value = await fn()
    await admin.query("ROLLBACK")
    return value
  } catch (error) {
    try {
      await admin.query("ROLLBACK")
    } catch {
      // The original error is the one the test must see.
    }
    throw error
  }
}

function proposalRow(id: string, firmId: string): PersistedProposal {
  return {
    id,
    firmId,
    sourceModule: "rls-test",
    classification: "internal",
    changeClass: "cosmetic",
    requestedClass: null,
    partition: "mutable",
    entryKey: `clause.${id.slice(0, 8)}`,
    payload: { wording: "synthetic" },
    proposedBy: "userA",
    status: "pending",
    decidedBy: null,
    decidedKind: null,
    decidedRole: null,
    declassify: false,
    payloadHash: "pending",
  }
}

async function seed(
  admin: pg.Client,
  ids: { proposalA: string; proposalB: string; versionA: string; versionB: string; judgmentId: string },
): Promise<void> {
  await admin.query(
    `INSERT INTO firm_feature_overrides (firm_id, flag, enabled) VALUES
       ('firmA', 'CORE_ENABLED', true),
       ('firmB', 'CORE_ENABLED', false)`,
  )
  await admin.query(
    `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by) VALUES
       ('firmA', 'retention', 'a-value', DATE '2026-01-01', 'userA'),
       ('firmB', 'retention', 'b-value', DATE '2026-01-01', 'userB')`,
  )
  await admin.query(
    `INSERT INTO idempotency_keys (firm_id, key, response) VALUES
       ('firmA', $1, '{"synthetic":"a"}'),
       ('firmB', $2, '{"synthetic":"b"}')`,
    [randomUUID(), randomUUID()],
  )
  await admin.query("BEGIN")
  await admin.query("SET LOCAL ROLE p6_service")
  await setTenant(admin, "firmA", "userA")
  await admin.query(
    `INSERT INTO change_proposals
       (id, firm_id, source_module, classification, change_class, partition, entry_key, payload, proposed_by, status)
     VALUES ($1, 'firmA', 'rls-test', 'internal', 'cosmetic', 'mutable', 'clause.a', '{}', 'userA', 'pending')`,
    [ids.proposalA],
  )
  await admin.query(
    `INSERT INTO master_versions
       (id, firm_id, version_no, action, diff, snapshot, author_id, author_kind)
     VALUES ($1, 'firmA', 1, 'apply', '{}', '{}', 'userA', 'system')`,
    [ids.versionA],
  )
  await admin.query(
    `INSERT INTO master_knowledge (firm_id, snapshot, classification, version_id)
     VALUES ('firmA', '{}', 'internal', $1)`,
    [ids.versionA],
  )
  await setTenant(admin, "firmB", "userB")
  await admin.query(
    `INSERT INTO change_proposals
       (id, firm_id, source_module, classification, change_class, partition, entry_key, payload, proposed_by, status)
     VALUES ($1, 'firmB', 'rls-test', 'internal', 'cosmetic', 'mutable', 'clause.b', '{}', 'userB', 'pending')`,
    [ids.proposalB],
  )
  await admin.query(
    `INSERT INTO master_versions
       (id, firm_id, version_no, action, diff, snapshot, author_id, author_kind)
     VALUES ($1, 'firmB', 1, 'apply', '{}', '{}', 'userB', 'system')`,
    [ids.versionB],
  )
  await admin.query(
    `INSERT INTO master_knowledge (firm_id, snapshot, classification, version_id)
     VALUES ('firmB', '{}', 'internal', $1)`,
    [ids.versionB],
  )
  await admin.query("COMMIT")
  await admin.query(
    `INSERT INTO judgment (id, case_title, classification, review_status)
     VALUES ($1, 'RLS probe v State', 'privileged', 'promoted')`,
    [ids.judgmentId],
  )
}

function provisionedLoginSuite(postgresUrl: string | undefined, suite: typeof describe | typeof describe.skip): void {
  suite("provisioned app login", () => {
    const stamp = randomBytes(4).toString("hex")
    const database = `rls_login_${stamp}`
    const appUser = `rlsapp_${stamp}`
    const migrateUser = `rlsmig_${stamp}`
    const appPassword = randomBytes(24).toString("hex")
    const migratePassword = randomBytes(24).toString("hex")
    const proposalB = randomUUID()
    let admin: pg.Client
    let directory = ""

    beforeAll(async () => {
      const maintenance = maintenanceDatabase(postgresUrl!)
      const bootstrap = new pg.Client({ ...configFor(postgresUrl!, maintenance), connectionTimeoutMillis: 10_000 })
      await bootstrap.connect()
      await bootstrap.query(`CREATE DATABASE ${quoteIdent(database)}`)
      await bootstrap.end()
      admin = new pg.Client({ ...configFor(postgresUrl!, database), connectionTimeoutMillis: 10_000 })
      await admin.connect()
      const files = fs.readdirSync(DDL_DIR).filter((name) => name.endsWith(".sql")).sort()
      for (const file of files) {
        await admin.query(fs.readFileSync(path.join(DDL_DIR, file), "utf8"))
      }
      await admin.query(fs.readFileSync(path.join(DDL_DIR, "013_row_level_security.sql"), "utf8"))
      directory = fs.mkdtempSync(path.join(os.tmpdir(), "rls-login-"))
      const appFile = path.join(directory, "app")
      const migrateFile = path.join(directory, "migrate")
      fs.writeFileSync(appFile, `${appPassword}\n`, { mode: 0o600 })
      fs.writeFileSync(migrateFile, `${migratePassword}\n`, { mode: 0o600 })
      const parsed = parseConnection(postgresUrl!)
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        POSTGRES_USER: parsed.user ?? "postgres",
        POSTGRES_DB: database,
        APP_DB_USER: appUser,
        MIGRATE_DB_USER: migrateUser,
        APP_DB_PASSWORD_FILE: appFile,
        MIGRATE_DB_PASSWORD_FILE: migrateFile,
      }
      if (parsed.host) env.PGHOST = parsed.host
      else delete env.PGHOST
      if (parsed.port) env.PGPORT = String(parsed.port)
      else delete env.PGPORT
      if (parsed.password) env.PGPASSWORD = parsed.password
      else delete env.PGPASSWORD
      delete env.POSTGRES_PASSWORD
      const result = spawnSync("bash", [path.join(process.cwd(), "corpus_service/docker/postgres/provision-roles.sh")], {
        env,
        encoding: "utf8",
      })
      if (result.status !== 0) {
        throw new Error(`provision-roles exited ${result.status}`)
      }
      await admin.query("BEGIN")
      await admin.query(
        `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
         VALUES ('firmA', 'seat', 'karachi', DATE '2026-01-01', 'userA')`,
      )
      await admin.query(
        `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
         VALUES ('firmB', 'seat', 'lahore', DATE '2026-01-01', 'userB')`,
      )
      await admin.query("SET LOCAL ROLE p6_service")
      await setTenant(admin, "firmB", "userB")
      await admin.query(
        `INSERT INTO change_proposals
           (id, firm_id, source_module, classification, change_class, partition, entry_key, payload, proposed_by, status)
         VALUES ($1, 'firmB', 'rls-test', 'internal', 'cosmetic', 'mutable', 'clause.b', '{}', 'userB', 'pending')`,
        [proposalB],
      )
      await admin.query("COMMIT")
    }, 180_000)

    afterAll(async () => {
      if (directory) fs.rmSync(directory, { recursive: true, force: true })
      await admin?.end().catch(() => undefined)
      const maintenance = maintenanceDatabase(postgresUrl!)
      const drop = new pg.Client({ ...configFor(postgresUrl!, maintenance), connectionTimeoutMillis: 10_000 })
      await drop.connect()
      await drop.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [database],
      )
      await drop.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)}`)
      await drop.query(`DROP ROLE IF EXISTS ${quoteIdent(appUser)}`)
      await drop.query(`DROP ROLE IF EXISTS ${quoteIdent(migrateUser)}`)
      await drop.end()
    })

    function loginPool(): pg.Pool {
      const url = parseConnection(postgresUrl!)
      url.database = database
      url.user = appUser
      url.password = appPassword
      return new pg.Pool({ ...configFor(toConnectionString(url), database), max: 1, connectionTimeoutMillis: 10_000 })
    }

    it("keeps firm B hidden when the login resets its role", async () => {
      const pool = loginPool()
      try {
        const visible = await withTenantTransaction(
          pool,
          { firmId: "firmA", userId: "userA" },
          async (client) => {
            await client.query("RESET ROLE")
            const afterReset = await client.query<{ firm: string }>(
              `SELECT firm_id AS firm FROM firm_decisions_register ORDER BY firm_id`,
            )
            await client.query(`SET LOCAL ROLE ${quoteIdent(appUser)}`)
            const afterLogin = await client.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM firm_decisions_register WHERE firm_id = 'firmB'`,
            )
            return { firms: afterReset.rows.map((row) => row.firm), hidden: afterLogin.rows[0]?.n }
          },
        )
        expect(visible.firms).toEqual(["firmA"])
        expect(visible.hidden).toBe(0)
      } finally {
        await pool.end()
      }
    })

    it("does not leak a transaction-local tenant setting onto the next checkout", async () => {
      const pool = loginPool()
      try {
        await withTenantTransaction(pool, { firmId: "firmA", userId: "userA" }, async (client) => {
          const set = await client.query<{ v: string }>(`SELECT current_setting('app.firm_id', true) AS v`)
          expect(set.rows[0]?.v).toBe("firmA")
        })
        const client = await pool.connect()
        try {
          const leaked = await client.query<{ v: string | null }>(`SELECT current_setting('app.firm_id', true) AS v`)
          expect(leaked.rows[0]?.v ?? "").toBe("")
          await client.query("BEGIN")
          await client.query(`SELECT set_config('app.firm_id', 'firmA', false)`)
          await client.query("COMMIT")
        } finally {
          client.release()
        }
        const again = await pool.connect()
        try {
          const stayed = await again.query<{ v: string | null }>(`SELECT current_setting('app.firm_id', true) AS v`)
          expect(stayed.rows[0]?.v).toBe("firmA")
          await again.query(`SELECT set_config('app.firm_id', '', false)`)
        } finally {
          again.release()
        }
      } finally {
        await pool.end()
      }
    })

    it("rejects a firm write when the user id is blank and keeps flags read-only", async () => {
      const pool = loginPool()
      const client = await pool.connect()
      try {
        await client.query("BEGIN")
        await client.query("SET LOCAL ROLE app_runtime")
        await client.query(`SELECT set_config('app.firm_id', 'firmA', true), set_config('app.user_id', '', true)`)
        await client.query("SAVEPOINT blank_user")
        await expect(
          client.query(
            `INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
             VALUES ('firmA', 'blank', 'no', DATE '2026-01-01', 'userA')`,
          ),
        ).rejects.toMatchObject({ code: "42501" })
        await client.query("ROLLBACK TO SAVEPOINT blank_user")
        const closed = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM feature_flags`)
        expect(closed.rows[0]?.n).toBe(0)
        await client.query(`SELECT set_config('app.user_id', 'userA', true)`)
        const open = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM feature_flags`)
        expect(open.rows[0]?.n).toBeGreaterThan(0)
        await client.query("SAVEPOINT flag_write")
        await expect(
          client.query(
            `INSERT INTO feature_flags (flag, description, layer) VALUES ('RLS_PROBE_FLAG', 'synthetic', 'L18')`,
          ),
        ).rejects.toMatchObject({ code: "42501" })
        await client.query("ROLLBACK TO SAVEPOINT flag_write")
        await client.query("ROLLBACK")
      } finally {
        client.release()
        await pool.end()
      }
    })

    it("does not grant the runtime role the shared corpus and rejects a cross-firm reference", async () => {
      const privilege = await admin.query<{ judgment: boolean; broad: boolean }>(
        `SELECT has_table_privilege('app_runtime', 'public.judgment', 'SELECT') AS judgment,
                EXISTS (
                  SELECT 1
                    FROM pg_policy pol
                    JOIN pg_class c ON c.oid = pol.polrelid
                    JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'public'
                     AND c.relname IN (
                       'feature_flags', 'firm_feature_overrides', 'firm_decisions_register', 'idempotency_keys',
                       'change_proposals', 'master_versions', 'master_knowledge'
                     )
                     AND pol.polpermissive
                     AND (
                       pol.polqual IS NULL
                       OR pg_get_expr(pol.polqual, pol.polrelid) IN ('true', '(true)')
                       OR pg_get_expr(pol.polwithcheck, pol.polrelid) IN ('true', '(true)')
                     )
                ) AS broad`,
      )
      expect(privilege.rows[0]).toEqual({ judgment: false, broad: false })
      const pool = loginPool()
      try {
        await expect(
          withTenantTransaction(
            pool,
            { firmId: "firmA", userId: "userA" },
            async (client) => {
              await client.query("SET LOCAL ROLE p6_service")
              await client.query(
                `INSERT INTO master_versions
                   (id, firm_id, proposal_id, version_no, action, diff, snapshot, author_id, author_kind)
                 VALUES ($1, 'firmA', $2, 1, 'apply', '{}', '{}', 'userA', 'system')`,
                [randomUUID(), proposalB],
              )
            },
            "p6_service",
          ),
        ).rejects.toMatchObject({ code: "23503" })
      } finally {
        await pool.end()
      }
    })
  })
}

function toConnectionString(parsed: ReturnType<typeof parseConnection>): string {
  const host = parsed.host ?? "127.0.0.1"
  const port = parsed.port ?? 5432
  const user = encodeURIComponent(parsed.user ?? "")
  const password = encodeURIComponent(parsed.password ?? "")
  const auth = password ? `${user}:${password}` : user
  return `postgresql://${auth}@${host}:${port}/${parsed.database ?? "postgres"}`
}
