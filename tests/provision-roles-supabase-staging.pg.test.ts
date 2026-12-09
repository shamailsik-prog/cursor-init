/**
 * PG16 proof that supabase-staging mode provisions when Annex A is owned by a
 * non-superuser admin, and that the other guards still hold.
 *
 * The container superuser is supabase_admin. It applies the DDL (013 changes
 * owners, which a non-superuser cannot do until it is a member of the new
 * owner), then the test moves every non-extension public object to postgres
 * and grants postgres ADMIN on the roles the script must administer. That is
 * the Supabase shape: postgres owns the objects, is not a superuser, and does
 * not hold BYPASSRLS. The script connects with a DSN whose host is a Supabase
 * name mapped to the container, not the local socket.
 */
import { randomBytes } from "node:crypto"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const REPO = process.cwd()
const IMAGE =
  "pgvector/pgvector:pg16@sha256:a97d77306ff47cc1d8add4d000cec2207da2e110746318df3137ce53c337ca30"
const HOST = "db.legalosstaging.supabase.co"
const DATABASE = "legal_os_staging"
const APP_USER = "corpus_app"
const MIG_USER = "corpus_migrate"
const MANAGED_PW = "qstg-managed-admin-not-default"
const BOOT_PW = "qstg-boot-not-a-default-value"
const PASSWORD_FILE = "/tmp/provision-passwords"
const DDL = [
  "001_corpus_contract.sql",
  "003_corpus_publication.sql",
  "004_authority_read_views.sql",
  "005_research_reader.sql",
  "006_research_terms.sql",
  "007_classification_coverage.sql",
  "008_classification_inventory.sql",
  "002_platform.sql",
  "009_p6_master.sql",
  "010_p6_learners_flag.sql",
  "011_p6_actor_key.sql",
  "013_row_level_security.sql",
]
const TENANT = [
  "feature_flags",
  "firm_feature_overrides",
  "firm_decisions_register",
  "idempotency_keys",
  "change_proposals",
  "master_versions",
  "master_knowledge",
]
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
]

for (const key of PROVIDER_KEYS) delete process.env[key]

const container = `stg-provision-${process.pid}-${randomBytes(3).toString("hex")}`
const secrets = new Set<string>([MANAGED_PW, BOOT_PW])

type Cmd = { status: number; stdout: string; stderr: string }

function redact(text: string): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join("[redacted]")
  return out
}

function docker(args: string[], input?: string): Cmd {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of PROVIDER_KEYS) delete env[key]
  const result = spawnSync("docker", args, { env, encoding: "utf8", input })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: `${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`,
  }
}

function must(cmd: Cmd, label: string): string {
  if (cmd.status !== 0) {
    throw new Error(redact(`${label}\n${cmd.stderr}\n${cmd.stdout}`))
  }
  return cmd.stdout.trim()
}

function adminSql(db: string, sql: string): string {
  return must(
    docker([
      "exec", "-i", "-u", "postgres", container,
      "psql", "-v", "ON_ERROR_STOP=1", "--no-psqlrc", "-q",
      "-U", "supabase_admin", "-d", db, "-tA",
    ], sql),
    sql.slice(0, 120),
  )
}

function applyDdl(): void {
  for (const file of DDL) {
    const applied = docker([
      "exec", "-u", "postgres", container,
      "psql", "-v", "ON_ERROR_STOP=1", "--no-psqlrc", "-q",
      "-U", "supabase_admin", "-d", DATABASE,
      "-c", "SET client_min_messages = warning",
      "-f", `/ddl/${file}`,
    ])
    if (applied.status !== 0) {
      throw new Error(`${file}\n${redact(applied.stderr)}`)
    }
  }
}

function provision(extra: string[]): Cmd {
  return docker([
    "exec",
    "-e", "PROVISION_TARGET=supabase-staging",
    "-e", "SIKANDER_DEPLOY_PROFILE=staging",
    "-e", "GCLOUD_PROJECT=sikander-legal-os-stg",
    "-e", `PROVISION_DSN=postgresql://postgres:${MANAGED_PW}@${HOST}:5432/${DATABASE}?sslmode=disable`,
    "-e", `APP_DB_USER=${APP_USER}`,
    "-e", `MIGRATE_DB_USER=${MIG_USER}`,
    "-e", "POSTGRES_USER=postgres",
    "-e", `POSTGRES_DB=${DATABASE}`,
    "-e", "POSTGRES_PASSWORD=",
    ...extra,
    container,
    "bash", "/opt/provision-roles.sh",
  ])
}

function readPasswords(): { app: string; migrate: string } {
  const raw = must(docker(["exec", container, "cat", PASSWORD_FILE]), "read password file")
  const vals = Object.fromEntries(raw.split("\n").filter(Boolean).map((line) => {
    const eq = line.indexOf("=")
    return [line.slice(0, eq), line.slice(eq + 1)]
  }))
  const app = vals.APP_DB_PASSWORD ?? ""
  const migrate = vals.MIGRATE_DB_PASSWORD ?? ""
  secrets.add(app)
  secrets.add(migrate)
  return { app, migrate }
}

describe("supabase-staging provision on PG16", () => {
  beforeAll(() => {
    const started = docker([
      "run", "-d", "--name", container,
      "--add-host", `${HOST}:127.0.0.1`,
      "-e", "POSTGRES_USER=supabase_admin",
      "-e", `POSTGRES_PASSWORD=${BOOT_PW}`,
      "-e", "POSTGRES_DB=postgres",
      "-v", `${path.join(REPO, "postgres/ddl")}:/ddl:ro`,
      "-v", `${path.join(REPO, "corpus_service/docker/postgres/provision-roles.sh")}:/opt/provision-roles.sh:ro`,
      IMAGE,
    ])
    must(started, "docker run")
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      const ping = docker(["exec", "-u", "postgres", container, "pg_isready", "-U", "supabase_admin"])
      if (ping.status === 0) break
      spawnSync("sleep", ["1"])
    }
    const ready = docker(["exec", "-u", "postgres", container, "pg_isready", "-U", "supabase_admin"])
    must(ready, "pg_isready")
    adminSql("postgres", `
      CREATE ROLE postgres LOGIN PASSWORD '${MANAGED_PW}'
        NOSUPERUSER CREATEROLE CREATEDB NOREPLICATION NOBYPASSRLS INHERIT;
      CREATE DATABASE ${DATABASE} OWNER postgres;
    `)
    applyDdl()
    adminSql(DATABASE, `
      DO $$
      DECLARE
        r record;
        dest oid := (SELECT oid FROM pg_roles WHERE rolname = 'postgres');
      BEGIN
        IF dest IS NULL OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE oid = dest) THEN
          RAISE EXCEPTION 'managed role is missing or privileged';
        END IF;
        FOR r IN
          SELECT c.oid::regclass AS rel, c.relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
             AND c.relowner <> dest
             AND NOT EXISTS (
               SELECT 1 FROM pg_depend d
                WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
             AND NOT (c.relkind = 'S' AND EXISTS (
               SELECT 1 FROM pg_depend d
                WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                  AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')))
        LOOP
          EXECUTE format('ALTER %s %s OWNER TO postgres',
            CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW'
                           WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE'
                           ELSE 'TABLE' END,
            r.rel);
        END LOOP;
        FOR r IN
          SELECT p.oid::regprocedure AS proc
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proowner <> dest AND p.prokind <> 'a'
             AND NOT EXISTS (
               SELECT 1 FROM pg_depend d
                WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        LOOP
          EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', r.proc);
        END LOOP;
      END $$;
      GRANT corpus_writer, app_runtime, p6_service, app_migrator
        TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET TRUE;
    `)
    const ownedByOther = adminSql(DATABASE, `
      SELECT count(*) FROM public.corpus_contract_relations() a
        JOIN pg_class c ON c.oid = a
        JOIN pg_roles o ON o.oid = c.relowner
       WHERE o.rolname <> 'postgres' OR o.rolsuper OR o.rolbypassrls
    `)
    if (ownedByOther !== "0") throw new Error(`annex relations not owned by the managed admin: ${ownedByOther}`)
  }, 180_000)

  afterAll(() => {
    docker(["rm", "-f", container])
  })

  it("provisions from a Supabase DSN and keeps the role, RLS, and firm guards", () => {
    const first = provision(["-e", `PROVISION_PASSWORD_OUT=${PASSWORD_FILE}`])
    if (first.status !== 0) {
      throw new Error(`provision\n${redact(first.stderr)}\n${redact(first.stdout)}`)
    }
    expect(first.stdout).toContain(`ready in ${DATABASE}`)
    expect(first.stdout.includes(MANAGED_PW)).toBe(false)
    expect(first.stderr.includes(MANAGED_PW)).toBe(false)
    const mode = must(docker(["exec", container, "stat", "-c", "%a", PASSWORD_FILE]), "stat")
    expect(mode).toBe("600")
    const before = must(docker(["exec", container, "sha256sum", PASSWORD_FILE]), "sha").split(" ")[0]
    const passwords = readPasswords()
    expect(passwords.app.length).toBeGreaterThanOrEqual(16)
    expect(passwords.migrate.length).toBeGreaterThanOrEqual(16)
    expect(passwords.app).not.toBe(passwords.migrate)
    expect(first.stdout.includes(passwords.app)).toBe(false)
    expect(first.stderr.includes(passwords.app)).toBe(false)
    expect(first.stdout.includes(passwords.migrate)).toBe(false)
    expect(first.stderr.includes(passwords.migrate)).toBe(false)

    const second = provision([
      "-e", `APP_DB_PASSWORD=${passwords.app}`,
      "-e", `MIGRATE_DB_PASSWORD=${passwords.migrate}`,
    ])
    if (second.status !== 0) {
      throw new Error(`re-provision\n${redact(second.stderr)}\n${redact(second.stdout)}`)
    }
    expect(second.stdout).toContain(`ready in ${DATABASE}`)
    expect(second.stdout.includes(passwords.app)).toBe(false)
    const after = must(docker(["exec", container, "sha256sum", PASSWORD_FILE]), "sha again").split(" ")[0]
    expect(after).toBe(before)

    const tenantList = TENANT.map((name) => `'${name}'`).join(", ")
    expect(adminSql(DATABASE, `
      SELECT (NOT rolsuper AND NOT rolbypassrls AND NOT rolcanlogin
              AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication)::text
        FROM pg_roles WHERE rolname = 'app_runtime'
    `)).toBe("true")
    expect(adminSql(DATABASE, `
      SELECT count(*) FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_roles o ON o.oid = c.relowner
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND o.rolname = 'app_runtime'
    `)).toBe("0")
    expect(adminSql(DATABASE, `
      SELECT inherit_option::text || ',' || set_option::text || ',' || admin_option::text
        FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        JOIN pg_roles u ON u.oid = m.member
       WHERE u.rolname = '${APP_USER}' AND g.rolname = 'app_runtime'
    `)).toBe("false,true,false")
    expect(adminSql(DATABASE, `
      SELECT inherit_option::text || ',' || set_option::text || ',' || admin_option::text
        FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        JOIN pg_roles u ON u.oid = m.member
       WHERE u.rolname = '${APP_USER}' AND g.rolname = 'p6_service'
    `)).toBe("false,true,false")
    expect(adminSql(DATABASE, `
      SELECT count(*) FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_roles o ON o.oid = c.relowner
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND c.relname IN (${tenantList})
         AND c.relrowsecurity AND c.relforcerowsecurity
         AND o.rolname IN ('${MIG_USER}', 'app_migrator')
         AND NOT o.rolsuper AND NOT o.rolbypassrls
         AND o.rolname NOT IN ('app_runtime', '${APP_USER}')
    `)).toBe(String(TENANT.length))
    expect(adminSql(DATABASE, `
      SELECT count(*) FROM pg_policy pol
        JOIN pg_class c ON c.oid = pol.polrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN (${tenantList})
         AND pol.polpermissive
         AND (pol.polqual IS NULL
              OR pg_get_expr(pol.polqual, pol.polrelid) IN ('true', '(true)')
              OR pg_get_expr(pol.polwithcheck, pol.polrelid) IN ('true', '(true)'))
    `)).toBe("0")
    expect(adminSql(DATABASE, `
      SELECT count(*) FROM public.corpus_contract_relations() a
        JOIN pg_class c ON c.oid = a
        JOIN pg_roles o ON o.oid = c.relowner
       WHERE o.rolsuper OR o.rolbypassrls OR o.rolname <> 'postgres'
    `)).toBe("0")
    expect(adminSql(DATABASE, `
      SELECT count(*) FROM public.corpus_contract_routines() f
        JOIN pg_proc p ON p.oid = f.routine
        JOIN pg_roles o ON o.oid = p.proowner
       WHERE o.rolsuper OR o.rolbypassrls OR o.rolname <> 'postgres'
    `)).toBe("0")

    adminSql(DATABASE, `
      INSERT INTO firm_decisions_register (firm_id, decision_key, decision_value, effective_from, decided_by)
      VALUES ('firmA', 'seat', 'karachi', DATE '2026-01-01', 'userA'),
             ('firmB', 'seat', 'lahore', DATE '2026-01-01', 'userB');
    `)
    const asRuntime = must(docker([
      "exec", "-e", `PGPASSWORD=${passwords.app}`, "-u", "postgres", container,
      "psql", "-h", HOST, "-U", APP_USER, "-d", DATABASE,
      "-v", "ON_ERROR_STOP=1", "--no-psqlrc", "-q", "-tA",
      "-c", `
        BEGIN;
        SET LOCAL ROLE app_runtime;
        SELECT set_config('app.firm_id', 'firmA', true);
        SELECT set_config('app.user_id', 'userA', true);
        SELECT (count(*) FILTER (WHERE firm_id = 'firmB'))::text || ',' ||
               (count(*) FILTER (WHERE firm_id = 'firmA'))::text
          FROM firm_decisions_register;
        COMMIT;
      `,
    ]), "app_runtime firmA")
    const counts = asRuntime.split("\n").map((line) => line.trim()).filter((line) => /^\d+,\d+$/.test(line))
    expect(counts).toEqual(["0,1"])
    const otherWay = must(docker([
      "exec", "-e", `PGPASSWORD=${passwords.app}`, "-u", "postgres", container,
      "psql", "-h", HOST, "-U", APP_USER, "-d", DATABASE,
      "-v", "ON_ERROR_STOP=1", "--no-psqlrc", "-q", "-tA",
      "-c", `
        BEGIN;
        SET LOCAL ROLE app_runtime;
        SELECT set_config('app.firm_id', 'firmB', true);
        SELECT set_config('app.user_id', 'userB', true);
        SELECT count(*) FILTER (WHERE firm_id = 'firmA') FROM firm_decisions_register;
        COMMIT;
      `,
    ]), "app_runtime firmB")
    const hidden = otherWay.split("\n").map((line) => line.trim()).filter((line) => /^\d+$/.test(line))
    expect(hidden).toContain("0")
  }, 120_000)
})
