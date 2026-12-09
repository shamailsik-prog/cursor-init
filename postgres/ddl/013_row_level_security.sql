-- C-03 row-level security. Platform migration, not Annex A.
-- apply-annex-a.sh does not apply this file. Run it after 011_p6_actor_key.sql,
-- when every application table already exists. Idempotent. No login password is created here.
--
-- Roles. app_migrator owns the platform tables and is not a login. app_runtime is the
-- tenant runtime role: NOLOGIN, NOBYPASSRLS, and it owns nothing. The bootstrap superuser
-- that applies this file stays the owner of Annex A relations (provision-roles.sh refuses
-- an Annex A relation that is not owned by a superuser). FORCE ROW LEVEL SECURITY covers
-- app_migrator. A superuser still bypasses row security; the runtime role cannot.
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

COMMIT;
