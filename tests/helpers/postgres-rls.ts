/**
 * C-03 Postgres row-level security.
 * Runs with the Gate G-0 postgres-ddl job when SIKANDER_POSTGRES_URL is set
 * (Postgres 16 with the vector extension). Outside CI the suite skips when the URL is unset.
 * Local: SIKANDER_POSTGRES_URL=postgresql://USER@127.0.0.1:5432/postgres npm run test:postgres-ddl
 * Synthetic firms only. This file does not print the connection string.
 */
import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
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

    it("applies the firm policy through the server transaction helper and the master store", async () => {
        const pool = new pg.Pool({ ...configFor(postgresUrl!, database), max: 1 })
      try {
        const inserted = await withTenantTransaction(
          pool,
          { firmId: "firmA", userId: "userA" },
          async (client) => {
            const result = await client.query(
              `INSERT INTO firm_feature_overrides (firm_id, flag, enabled)
               VALUES ('firmA', 'L18_TEMPLATE_EXAMPLE', true)
               RETURNING firm_id`,
            )
            return result.rows[0]?.firm_id
          },
          "app_runtime",
        )
        expect(inserted).toBe("firmA")
        await expect(
          withTenantTransaction(
            pool,
            { firmId: "firmA", userId: "userA" },
            async (client) => {
              await client.query(
                `INSERT INTO firm_feature_overrides (firm_id, flag, enabled)
                 VALUES ('firmB', 'L18_TEMPLATE_EXAMPLE', false)`,
              )
            },
            "app_runtime",
          ),
        ).rejects.toMatchObject({ code: "42501" })

        const store = createPgMasterStore(pool)
        const row = proposalRow(randomUUID(), "firmA")
        await runWithTenant({ firmId: "firmA", userId: "userA" }, () => store.insertProposal(row))
        const hidden = await runWithTenant({ firmId: "firmB", userId: "userB" }, () => store.getProposal(row.id))
        expect(hidden).toBeNull()
        const shown = await runWithTenant({ firmId: "firmA", userId: "userA" }, () => store.getProposal(row.id))
        expect(shown?.firmId).toBe("firmA")
        await expect(store.insertProposal(proposalRow(randomUUID(), "firmA"))).rejects.toThrow(/row-level security/)
      } finally {
        await pool.end()
      }
    })
  })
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
