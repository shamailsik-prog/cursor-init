-- C-03 row-level security. Platform migration, not Annex A.
-- apply-annex-a.sh does not apply this file. Run it after 011_p6_actor_key.sql,
-- when every application table already exists. Idempotent. No login password is created here.
--
-- Roles. The migration login (MIGRATE_DB_USER, from provision-roles.sh) owns the platform
-- tables. This file first names app_migrator, a NOLOGIN NOBYPASSRLS role, so a database
-- that has not been provisioned yet is not left owned by the bootstrap superuser.
-- provision-roles.sh then moves every non-Annex table to the migration login, which is
-- also NOBYPASSRLS, and grants the app login SET (not INHERIT) on app_runtime and p6_service.
-- app_runtime owns nothing. Annex A stays owned by the bootstrap superuser. FORCE ROW
-- LEVEL SECURITY covers the migration login and app_migrator. A superuser still bypasses
-- row security; the runtime role cannot.
--
-- Session keys, set per transaction by the server (SET LOCAL / set_config(..., true)):
--   app.firm_id   the tenant firm
--   app.user_id   the acting user
-- Both empty or unset fail closed on tenant tables. There is no matter key in this schema.
-- Matter membership lives outside Postgres, so no policy filters on a matter.
--
-- Local proof: SIKANDER_POSTGRES_URL=postgres://... npm run test:postgres-ddl
-- Postgres 16 with the vector extension. The suite skips when that URL is unset.

BEGIN;

CREATE OR REPLACE FUNCTION public.app_firm_id() RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN pg_catalog.btrim(pg_catalog.current_setting('app.firm_id', true)) = '' THEN NULL
    ELSE pg_catalog.btrim(pg_catalog.current_setting('app.firm_id', true))
  END
$fn$;

CREATE OR REPLACE FUNCTION public.app_user_id() RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true)) = '' THEN NULL
    ELSE pg_catalog.btrim(pg_catalog.current_setting('app.user_id', true))
  END
$fn$;

DO $$ BEGIN
  CREATE ROLE app_migrator NOLOGIN NOINHERIT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER ROLE app_migrator NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

DO $$ BEGIN
  CREATE ROLE app_runtime NOLOGIN NOINHERIT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER ROLE app_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

GRANT USAGE ON SCHEMA public TO app_runtime, app_migrator;

-- Shared legal corpus. No firm_id column: one catalogue for every firm.
-- shared_corpus keeps the corpus roles and the classification trigger able to see rows.
-- app_runtime_closed denies the tenant runtime role even if a grant is added later.
DO $$
DECLARE
  rel text;
  shared text[] := ARRAY[
    'classification_rank',
    'source_provenance',
    'court',
    'judge',
    'instrument',
    'statute',
    'statute_section',
    'statute_section_version',
    'judgment',
    'judgment_version',
    'citation',
    'treatment',
    'corpus_metadata',
    'corpus_embeddings',
    'judgment_classification_declassify_audit',
    'judgment_declassify_grant',
    'corpus_publication',
    'corpus_publication_item',
    'corpus_publication_grant',
    'corpus_research_term',
    'corpus_research_term_df'
  ];
BEGIN
  FOREACH rel IN ARRAY shared LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', rel);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', rel);
    EXECUTE format('DROP POLICY IF EXISTS shared_corpus ON public.%I', rel);
    EXECUTE format('DROP POLICY IF EXISTS app_runtime_closed ON public.%I', rel);
    EXECUTE format(
      'CREATE POLICY shared_corpus ON public.%I FOR ALL USING (true) WITH CHECK (true)',
      rel
    );
    EXECUTE format(
      'CREATE POLICY app_runtime_closed ON public.%I AS RESTRICTIVE FOR ALL TO app_runtime USING (false) WITH CHECK (false)',
      rel
    );
  END LOOP;
END $$;

-- Global flag registry. No firm_id: the row is not a firm's data.
-- A tenant context may read it. There is no write policy, so a non-superuser cannot write it.
ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feature_flags FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS flag_read_with_tenant ON public.feature_flags;
CREATE POLICY flag_read_with_tenant ON public.feature_flags
  FOR SELECT
  USING (public.app_firm_id() IS NOT NULL AND public.app_user_id() IS NOT NULL);
GRANT SELECT ON TABLE public.feature_flags TO app_runtime;

-- Firm-scoped platform and master tables. The row is visible only to its firm,
-- and only when the acting user is set. Writes must name that same firm.
DO $$
DECLARE
  rel text;
  firm_tables text[] := ARRAY[
    'firm_feature_overrides',
    'firm_decisions_register',
    'idempotency_keys',
    'change_proposals',
    'master_versions',
    'master_knowledge'
  ];
BEGIN
  FOREACH rel IN ARRAY firm_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', rel);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', rel);
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_migrator', rel);
    EXECUTE format('DROP POLICY IF EXISTS firm_tenant ON public.%I', rel);
    EXECUTE format(
      'CREATE POLICY firm_tenant ON public.%I FOR ALL '
      || 'USING (firm_id = public.app_firm_id() AND public.app_user_id() IS NOT NULL) '
      || 'WITH CHECK (firm_id = public.app_firm_id() AND public.app_user_id() IS NOT NULL)',
      rel
    );
  END LOOP;
END $$;

ALTER TABLE public.feature_flags OWNER TO app_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.firm_feature_overrides,
  public.firm_decisions_register,
  public.idempotency_keys
TO app_runtime;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.change_proposals,
  public.master_knowledge
TO app_runtime;

GRANT SELECT, INSERT ON TABLE public.master_versions TO app_runtime;

-- Foreign keys do not consult row security, so a single-column id reference lets firm A
-- point at firm B. The composite key includes firm_id. A null id is still allowed.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.change_proposals'::regclass
       AND contype = 'u'
       AND pg_get_constraintdef(oid) = 'UNIQUE (firm_id, id)'
  ) THEN
    ALTER TABLE public.change_proposals
      ADD CONSTRAINT change_proposals_firm_id_id_key UNIQUE (firm_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.master_versions'::regclass
       AND contype = 'u'
       AND pg_get_constraintdef(oid) = 'UNIQUE (firm_id, id)'
  ) THEN
    ALTER TABLE public.master_versions
      ADD CONSTRAINT master_versions_firm_id_id_key UNIQUE (firm_id, id);
  END IF;
END $$;

DO $$
DECLARE
  old_fk record;
BEGIN
  FOR old_fk IN
    SELECT c.oid::regclass AS rel, con.conname
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname IN ('master_versions', 'master_knowledge')
       AND con.contype = 'f'
       AND pg_get_constraintdef(con.oid) NOT LIKE 'FOREIGN KEY (firm_id,%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', old_fk.rel, old_fk.conname);
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.master_versions'::regclass
       AND conname = 'master_versions_proposal_firm_fkey'
  ) THEN
    ALTER TABLE public.master_versions
      ADD CONSTRAINT master_versions_proposal_firm_fkey
      FOREIGN KEY (firm_id, proposal_id) REFERENCES public.change_proposals (firm_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.master_versions'::regclass
       AND conname = 'master_versions_parent_firm_fkey'
  ) THEN
    ALTER TABLE public.master_versions
      ADD CONSTRAINT master_versions_parent_firm_fkey
      FOREIGN KEY (firm_id, parent_version_id) REFERENCES public.master_versions (firm_id, id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.master_knowledge'::regclass
       AND conname = 'master_knowledge_version_firm_fkey'
  ) THEN
    ALTER TABLE public.master_knowledge
      ADD CONSTRAINT master_knowledge_version_firm_fkey
      FOREIGN KEY (firm_id, version_id) REFERENCES public.master_versions (firm_id, id);
  END IF;
END $$;

COMMIT;
