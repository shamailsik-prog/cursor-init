#!/usr/bin/env bash
# Least-privilege Postgres roles for the corpus service (audit F30). Idempotent.
#
# Runs in two places as the container OS user "postgres" over the local socket:
#   1. fresh volume: the image entrypoint runs it from /docker-entrypoint-initdb.d/ after
#      10-init.sql has created the extensions;
#   2. existing volume: scripts/rotate_postgres_password.sh runs it via
#      `docker compose exec -u postgres postgres /docker-entrypoint-initdb.d/20-provision-roles.sh`.
#
# Staging-only managed Postgres (Supabase legal-os-staging). PROVISION_TARGET=supabase-staging
# connects with PROVISION_DSN, a postgres URI, instead of the local socket. The URI is never
# printed. The managed admin role is postgres: it is not a superuser, it must not hold
# BYPASSRLS, and it is the owner of record for Annex A. SIKANDER_DEPLOY_PROFILE must be
# staging. The mode is refused when that profile is production or prod, when GCLOUD_PROJECT,
# GOOGLE_CLOUD_PROJECT, GCP_PROJECT, FIREBASE_PROJECT, SIKANDER_GCP_PROJECT, or
# FIREBASE_CONFIG projectId is sikander-legal-os-prod, and when the DSN host is not a
# Supabase host (a name under supabase.co or supabase.com). Production uses a real superuser
# host over the local socket and leaves PROVISION_TARGET unset. In this mode the app and
# migrate login passwords may come from the environment, or be generated into
# PROVISION_PASSWORD_OUT (mode 0600) only after the transaction commits. An existing
# file is left in place when provisioning fails. They are not written to stdout.
#
# Roles (all NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS):
#   corpus_clients   NOLOGIN group; pg_hba.conf only lets its members in over TCP (TLS + SCRAM).
#   MIGRATE_DB_USER  schema owner: CONNECT, USAGE + CREATE on schema public. Used only by the
#                    one-shot `migrate` compose service (Base.metadata.create_all + seed).
#   APP_DB_USER      runtime role for api/workers/beat: CONNECT, USAGE on public, and
#                    SELECT/INSERT/UPDATE/DELETE on tables (USAGE/SELECT/UPDATE on sequences).
#                    No DDL, no TRUNCATE, no CREATE on the database or schema.
#                    NOBYPASSRLS. It does not own application tables.
# 013_row_level_security.sql (platform, not Annex A) adds app_runtime (NOLOGIN, NOBYPASSRLS,
# not an owner) and app_migrator (owner of the platform tables until the move below).
# This script never grants BYPASSRLS. When that migration is present in this database it
# checks forced RLS on the tenant tables, rejects a permissive USING (true) policy on them,
# and grants the app login app_runtime and p6_service WITH INHERIT FALSE, SET TRUE.
# The bootstrap superuser (POSTGRES_USER) keeps only extensions and catalog ownership; existing
# application tables it owns (pre-F30 installs created them as the superuser) move to
# MIGRATE_DB_USER.
#
# Annex A corpus contract (audit F19, PR 2b). 15-apply-annex-a.sh applies postgres/ddl 001, 003-008 as
# the bootstrap superuser before this script runs, which refuses to run without it. Its relations
# (public.corpus_contract_relations()) and routines (public.corpus_contract_routines()) stay owned by
# that superuser, or by the managed admin role in supabase-staging mode: the relations are left out
# of the ownership move and of the runtime role's DML grants.
# On every run this script resets, on every Annex A relation and the sequences they own, any grant to
# APP_DB_USER, MIGRATE_DB_USER, corpus_clients or PUBLIC (001/003 grant PUBLIC nothing there), and on
# every Annex A routine any grant to those three roles, and to PUBLIC wherever the DDL itself keeps
# EXECUTE from PUBLIC (all but 001's trigger function enforce_monotonic_classification(), which keeps
# PostgreSQL's default and cannot be called directly). The grants the DDL makes to corpus_reader,
# corpus_writer, corpus_declassify, corpus_authority_reader (004, the draft gate's reader role) and
# corpus_research_reader (005, the research reader role) are left alone. APP_DB_USER is a member of corpus_writer WITH
# INHERIT FALSE, SET TRUE (D14): it holds none of corpus_writer's rights until scraper.publication
# switches to it (SET LOCAL ROLE) for one audited publication. MIGRATE_DB_USER gets no corpus_* role.
# 004 (audit F05) adds four authority read views and re-defines the inventory with them. Before changing
# anything this script refuses an Annex A view the inventory does not list (F05 plan D20): a public
# relation named v_authority_%, or a view or materialized view whose rewrite rule depends on an
# inventory relation. That is the state re-applying 003 alone after 004 leaves; the ownership move
# below would otherwise hand those views to the migration role, which could redefine them.
# 005 (audit FA-D5-003, FA-DATA-003) adds the research reader role corpus_research_reader, its two
# v_research_* views (in the inventory, so the name guard covers v_research_% as well), and takes
# v_source_provenance and corpus_embeddings back from corpus_reader. This script refuses to run without
# 005's role, grants it USAGE on schema public like the other Annex A roles, and leaves its grants alone.
# Because the runtime role can SET ROLE corpus_writer, whatever corpus_writer holds the runtime role can
# reach: 001 creates corpus_writer with no privileged attribute and no membership, but leaves a role that
# already exists as it is, so every run resets corpus_writer to NOSUPERUSER NOCREATEDB NOCREATEROLE
# NOREPLICATION NOBYPASSRLS NOINHERIT (001's NOINHERIT) and revokes every membership it holds (Codex P1
# on #50). corpus_writer, corpus_reader, corpus_authority_reader and corpus_research_reader get USAGE on schema
# public (revoked from PUBLIC below), which their own grants need; none of them can log in. PostgreSQL 16 or later is required
# (pg_auth_members.inherit_option / set_option).
#
# It then checks the result in the same transaction and rolls everything back on any surprise:
# memberships of the two application roles other than corpus_clients, the app's single
# corpus_writer membership, and (when 009 and 013 created them) the app's app_runtime and
# p6_service memberships, each INHERIT FALSE, SET TRUE, no admin; a privileged attribute on corpus_writer,
# or any membership it holds; an Annex A relation or routine not
# owned by a superuser (in supabase-staging mode, not owned by the managed admin role
# postgres, which itself must not be a superuser and must not hold BYPASSRLS); any table or
# column privilege on an Annex A relation, or any privilege on a
# sequence one owns, that either application role holds directly, through corpus_clients or PUBLIC, or
# through a role it inherits; EXECUTE on an Annex A routine the DDL keeps from PUBLIC, for either
# application role (directly, or through corpus_clients, PUBLIC or an inherited role), corpus_clients
# or PUBLIC. A membership a role can only SET and does not inherit (the app's corpus_writer) grants
# nothing here, so corpus_writer's own EXECUTE on corpus_publication_begin/finish does not trip it.
#
# Every reset REVOKE that could meet a privilege an application role holds WITH GRANT OPTION and passed
# on (database, schema public, the runtime role's tables and sequences, the Annex A relations, sequences
# and routines) is CASCADE, so the reset takes the whole chain down instead of failing on it (re-audit
# L1). It removes only grants that depend on a revoked grant option: the grants the DDL makes to
# corpus_reader, corpus_writer, corpus_declassify, corpus_authority_reader and corpus_research_reader come from the object owner
# and are untouched. The
# bootstrap superuser's default privileges are reset as well (re-audit L2): in schema public, globally
# and in any other schema, none of them may hand a future object to either application role or
# corpus_clients, nor a future table or sequence to PUBLIC. Functions keep PostgreSQL's default EXECUTE
# for PUBLIC: without it, a function an extension script (pgvector, pg_trgm, pgcrypto) later creates as
# this role would not be callable by the runtime role.
#
# Passwords come from files (compose secrets: APP_DB_PASSWORD_FILE, MIGRATE_DB_PASSWORD_FILE,
# POSTGRES_PASSWORD_FILE) or, failing that, the variable itself. supabase-staging mode may
# instead generate the two login passwords into PROVISION_PASSWORD_OUT (mode 0600). They reach
# psql through its environment (\getenv), never argv, and the DSN is not passed on the command line.
provision_corpus_roles() (
  set -euo pipefail
  fail() { echo "provision-roles: $*" >&2; exit 1; }
  password_stage=""
  cleanup_password_stage() {
    if [[ -n $password_stage && -f $password_stage ]]; then
      rm -f "$password_stage"
    fi
  }
  trap cleanup_password_stage EXIT
  for v in APP_DB_PASSWORD MIGRATE_DB_PASSWORD POSTGRES_PASSWORD; do
    f="${v}_FILE"
    if [[ -z ${!v:-} && -n ${!f:-} ]]; then
      [[ -r ${!f} ]] || { echo "provision-roles: $f=${!f} is not readable" >&2; exit 1; }
      export "$v=$(<"${!f}")"
    fi
  done

  urldecode() {
    local encoded="$1" out="" rest hex
    # A postgres URI uses percent-encoding. A literal '+' is part of the password.
    while [[ $encoded == *%* ]]; do
      out+=${encoded%%%*}
      rest=${encoded#*%}
      hex=${rest:0:2}
      if [[ ! $hex =~ ^[0-9A-Fa-f]{2}$ ]]; then
        return 1
      fi
      out+=$(printf "\\x${hex}")
      encoded=${rest:2}
    done
    printf '%s' "${out}${encoded}"
  }
  decode_or_fail() {
    local raw_lc decoded
    raw_lc=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
    if [[ $raw_lc == *%0a* || $raw_lc == *%0d* || $raw_lc == *%00* ]]; then
      fail "PROVISION_DSN has a control character"
    fi
    decoded=$(urldecode "$1") || fail "PROVISION_DSN has a bad percent-escape"
    case "$decoded" in
      *$'\n'*|*$'\r'*) fail "PROVISION_DSN has a control character" ;;
    esac
    printf '%s' "$decoded"
  }
  project_value() {
    local raw="$1" trimmed
    trimmed=${raw//[[:space:]]/}
    printf '%s' "$trimmed"
  }
  refuse_managed_target() {
    local profile project v firebase_project
    profile=$(printf '%s' "${SIKANDER_DEPLOY_PROFILE:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
    case "$profile" in
      production|prod) fail "supabase-staging mode is refused when the deploy profile is production" ;;
    esac
    firebase_project=""
    if [[ -n ${FIREBASE_CONFIG:-} ]]; then
      local firebase_re='"projectId"[[:space:]]*:[[:space:]]*"([^"]+)"'
      if [[ $FIREBASE_CONFIG =~ $firebase_re ]]; then
        firebase_project=$(project_value "${BASH_REMATCH[1]}")
      else
        fail "supabase-staging mode refuses FIREBASE_CONFIG without a projectId"
      fi
    fi
    for v in GCLOUD_PROJECT GOOGLE_CLOUD_PROJECT GCP_PROJECT FIREBASE_PROJECT SIKANDER_GCP_PROJECT; do
      project=$(project_value "${!v:-}")
      if [[ -n $project && $project == "sikander-legal-os-prod" ]]; then
        fail "supabase-staging mode is refused for project sikander-legal-os-prod"
      fi
    done
    if [[ $firebase_project == "sikander-legal-os-prod" ]]; then
      fail "supabase-staging mode is refused for project sikander-legal-os-prod"
    fi
    if [[ $profile != "staging" ]]; then
      fail "supabase-staging mode requires SIKANDER_DEPLOY_PROFILE=staging"
    fi
    for v in GCLOUD_PROJECT GOOGLE_CLOUD_PROJECT GCP_PROJECT FIREBASE_PROJECT SIKANDER_GCP_PROJECT; do
      project=$(project_value "${!v:-}")
      if [[ -n $project && $project != "sikander-legal-os-stg" ]]; then
        fail "supabase-staging mode is refused for project ${project}"
      fi
    done
    if [[ -n $firebase_project && $firebase_project != "sikander-legal-os-stg" ]]; then
      fail "supabase-staging mode is refused for project ${firebase_project}"
    fi
  }
  parse_provision_dsn() {
    local dsn rest userinfo hostpart hostport restpath query key val part
    local -a parts
    dsn=${PROVISION_DSN:-}
    if [[ -z $dsn || $dsn != "${dsn//[[:space:]]/}" ]]; then
      fail "PROVISION_DSN must be a single-line postgres URI"
    fi
    case "$dsn" in
      postgres://*|postgresql://*) ;;
      *) fail "PROVISION_DSN must be a postgres URI" ;;
    esac
    if (( ${#dsn} > 4096 )); then fail "PROVISION_DSN is not a usable connection string"; fi
    rest=${dsn#*://}
    if [[ $rest != *@* ]]; then fail "PROVISION_DSN must name a user, password, and host"; fi
    userinfo=${rest%@*}
    hostpart=${rest##*@}
    if [[ $userinfo != *:* ]]; then fail "PROVISION_DSN must name a user and a password"; fi
    dsn_user=$(decode_or_fail "${userinfo%%:*}")
    dsn_password=$(decode_or_fail "${userinfo#*:}")
    if [[ -z $dsn_user || -z $dsn_password ]]; then fail "PROVISION_DSN must name a user and a password"; fi
    if [[ $dsn_user != "postgres" ]]; then fail "supabase-staging mode requires the DSN user postgres"; fi
    if [[ $hostpart != */* ]]; then fail "PROVISION_DSN is missing a database name"; fi
    hostport=${hostpart%%/*}
    restpath=${hostpart#*/}
    if [[ $hostport == *:* ]]; then
      dsn_host=$(decode_or_fail "${hostport%%:*}")
      dsn_port=$(decode_or_fail "${hostport##*:}")
    else
      dsn_host=$(decode_or_fail "$hostport")
      dsn_port=5432
    fi
    dsn_db=$(decode_or_fail "${restpath%%\?*}")
    query=""
    if [[ $restpath == *\?* ]]; then query=${restpath#*\?}; fi
    dsn_host=${dsn_host%.}
    dsn_host=$(printf '%s' "$dsn_host" | tr '[:upper:]' '[:lower:]')
    local host_re='^[a-z0-9-]+(\.[a-z0-9-]+)+\.supabase\.(co|com)$'
    if [[ ! $dsn_host =~ $host_re ]]; then
      fail "PROVISION_DSN host is not a Supabase host"
    fi
    if [[ ! $dsn_port =~ ^[0-9]+$ ]] || (( dsn_port < 1 || dsn_port > 65535 )); then
      fail "PROVISION_DSN port is not usable"
    fi
    if [[ ! $dsn_db =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]]; then
      fail "PROVISION_DSN database name is not usable"
    fi
    dsn_sslmode=""
    dsn_connect_timeout=""
    if [[ -n $query ]]; then
      IFS='&' read -ra parts <<< "$query"
      for part in "${parts[@]}"; do
        [[ -n $part ]] || fail "PROVISION_DSN query parameter is not allowed"
        key=$(decode_or_fail "${part%%=*}")
        if [[ $part == *=* ]]; then val=$(decode_or_fail "${part#*=}"); else val=""; fi
        case "$key" in
          sslmode)
            [[ -z $dsn_sslmode ]] || fail "PROVISION_DSN query parameter is not allowed"
            case "$val" in
              disable|allow|prefer|require|verify-ca|verify-full) dsn_sslmode=$val ;;
              *) fail "PROVISION_DSN sslmode is not allowed" ;;
            esac
            ;;
          connect_timeout)
            [[ -z $dsn_connect_timeout ]] || fail "PROVISION_DSN query parameter is not allowed"
            [[ $val =~ ^[0-9]+$ ]] || fail "PROVISION_DSN connect_timeout is not allowed"
            dsn_connect_timeout=$val
            ;;
          host|hostaddr|port|user|password|dbname|options|service|passfile|target_session_attrs)
            fail "PROVISION_DSN query must not set ${key}"
            ;;
          *) fail "PROVISION_DSN query parameter is not allowed" ;;
        esac
      done
    fi
  }
  gen_secret() {
    local raw
    raw=$(od -An -N 32 -tx1 /dev/urandom | tr -d ' \n')
    [[ ${#raw} -ge 32 ]] || fail "could not generate a password"
    printf '%s' "${raw:0:32}"
  }
  check_password_out() {
    local out="$1" dir
    case "$out" in
      -|/dev/stdout|/dev/stderr|/dev/fd/*) fail "PROVISION_PASSWORD_OUT must be a regular file" ;;
    esac
    if [[ $out == *[[:space:]]* || -z $out ]]; then fail "PROVISION_PASSWORD_OUT must be a regular file"; fi
    if [[ -L $out ]]; then fail "PROVISION_PASSWORD_OUT must not be a symlink"; fi
    if [[ -e $out && ! -f $out ]]; then fail "PROVISION_PASSWORD_OUT must be a regular file"; fi
    dir=$(dirname -- "$out")
    [[ -d $dir && ! -L $dir ]] || fail "PROVISION_PASSWORD_OUT directory is missing"
  }
  publish_password_file() {
    local out="$1" old mode dir
    check_password_out "$out"
    dir=$(dirname -- "$out")
    old=$(umask)
    umask 077
    password_stage=$(mktemp "$dir/.provision-passwords.XXXXXX")
    chmod 0600 "$password_stage"
    printf 'APP_DB_USER=%s\nAPP_DB_PASSWORD=%s\nMIGRATE_DB_USER=%s\nMIGRATE_DB_PASSWORD=%s\n' \
      "$APP_DB_USER" "$APP_DB_PASSWORD" "$MIGRATE_DB_USER" "$MIGRATE_DB_PASSWORD" > "$password_stage"
    chmod 0600 "$password_stage"
    umask "$old"
    if [[ -L $out || ( -e $out && ! -f $out ) ]]; then
      fail "PROVISION_PASSWORD_OUT must be a regular file"
    fi
    mv -f "$password_stage" "$out"
    password_stage=""
    chmod 0600 "$out"
    mode=$(stat -c %a "$out")
    [[ $mode == 600 ]] || fail "password file mode is not 0600"
  }

  target=${PROVISION_TARGET:-}
  if [[ -n $target && $target != "supabase-staging" ]]; then
    fail "PROVISION_TARGET must be unset or supabase-staging"
  fi
  managed=0
  if [[ $target == "supabase-staging" ]]; then
    managed=1
    refuse_managed_target
    parse_provision_dsn
    if [[ -n ${POSTGRES_USER:-} && $POSTGRES_USER != "$dsn_user" ]]; then
      fail "POSTGRES_USER does not match the DSN user"
    fi
    export POSTGRES_USER="$dsn_user"
    if [[ -n ${POSTGRES_DB:-} && $POSTGRES_DB != "$dsn_db" ]]; then
      fail "POSTGRES_DB does not match the DSN database"
    fi
    export POSTGRES_DB="$dsn_db"
    if [[ -n ${POSTGRES_PASSWORD:-} && $POSTGRES_PASSWORD != "$dsn_password" ]]; then
      fail "POSTGRES_PASSWORD does not match PROVISION_DSN"
    fi
    export POSTGRES_PASSWORD="$dsn_password"
  fi

  : "${POSTGRES_USER:?POSTGRES_USER required}"
  : "${APP_DB_USER:?APP_DB_USER required}"
  : "${MIGRATE_DB_USER:?MIGRATE_DB_USER required}"
  if [[ $managed -eq 0 ]]; then
    export POSTGRES_DB="${POSTGRES_DB:-legal_scraper}"
  fi
  generated_passwords=0
  if [[ $managed -eq 1 && -z ${APP_DB_PASSWORD:-} && -z ${MIGRATE_DB_PASSWORD:-} ]]; then
    if [[ -z ${PROVISION_PASSWORD_OUT:-} ]]; then
      fail "supabase-staging mode needs APP_DB_PASSWORD and MIGRATE_DB_PASSWORD, or PROVISION_PASSWORD_OUT"
    fi
    APP_DB_PASSWORD=$(gen_secret)
    MIGRATE_DB_PASSWORD=$(gen_secret)
    if [[ $APP_DB_PASSWORD == "$MIGRATE_DB_PASSWORD" ]]; then
      MIGRATE_DB_PASSWORD=$(gen_secret)
    fi
    export APP_DB_PASSWORD MIGRATE_DB_PASSWORD
    generated_passwords=1
  elif [[ $managed -eq 1 && ( -z ${APP_DB_PASSWORD:-} || -z ${MIGRATE_DB_PASSWORD:-} ) ]]; then
    fail "APP_DB_PASSWORD and MIGRATE_DB_PASSWORD must both be set, or both be generated"
  fi
  : "${APP_DB_PASSWORD:?APP_DB_PASSWORD required}"
  : "${MIGRATE_DB_PASSWORD:?MIGRATE_DB_PASSWORD required}"
  name_re='^[a-z_][a-z0-9_]{0,62}$'
  for v in APP_DB_USER MIGRATE_DB_USER; do
    n=${!v}
    if ! [[ $n =~ $name_re ]]; then fail "$v must match $name_re"; fi
    if [[ $n == pg_* || $n == postgres || $n == corpus_clients ]]; then fail "$v may not be '$n'"; fi
  done
  if [[ $APP_DB_USER == "$POSTGRES_USER" ]]; then fail "APP_DB_USER must differ from the bootstrap POSTGRES_USER"; fi
  if [[ $MIGRATE_DB_USER == "$POSTGRES_USER" ]]; then fail "MIGRATE_DB_USER must differ from the bootstrap POSTGRES_USER"; fi
  if [[ $APP_DB_USER == "$MIGRATE_DB_USER" ]]; then fail "APP_DB_USER and MIGRATE_DB_USER must differ"; fi
  for v in APP_DB_PASSWORD MIGRATE_DB_PASSWORD; do
    p=${!v}
    if (( ${#p} < 16 )); then fail "$v must be at least 16 characters"; fi
    case "${p,,}" in
      legal|legal_scraper_pass|postgres|password|changeme|change_me|admin|secret) fail "$v is a known default" ;;
    esac
  done
  if [[ $APP_DB_PASSWORD == "$MIGRATE_DB_PASSWORD" ]]; then fail "APP_DB_PASSWORD and MIGRATE_DB_PASSWORD must differ"; fi
  if [[ -n ${POSTGRES_PASSWORD:-} ]] \
     && [[ $APP_DB_PASSWORD == "$POSTGRES_PASSWORD" || $MIGRATE_DB_PASSWORD == "$POSTGRES_PASSWORD" ]]; then
    fail "application role passwords must differ from POSTGRES_PASSWORD"
  fi
  if [[ $generated_passwords -eq 1 ]]; then
    check_password_out "$PROVISION_PASSWORD_OUT"
  fi

  export PROVISION_TARGET="${target}"
  local_psql=(psql -v ON_ERROR_STOP=1 --no-psqlrc --no-password --quiet)
  if [[ $managed -eq 1 ]]; then
    unset PROVISION_DSN PGSERVICE PGSERVICEFILE PGOPTIONS PGHOSTADDR PGREQUIRESSL PGREALM PGPASSFILE
    export PGHOST="$dsn_host" PGPORT="$dsn_port" PGUSER="$dsn_user" PGDATABASE="$dsn_db" PGPASSWORD="$dsn_password"
    if [[ -n $dsn_sslmode ]]; then export PGSSLMODE="$dsn_sslmode"; else unset PGSSLMODE || true; fi
    if [[ -n $dsn_connect_timeout ]]; then
      export PGCONNECT_TIMEOUT="$dsn_connect_timeout"
    else
      export PGCONNECT_TIMEOUT=10
    fi
    local_psql+=(--host "$PGHOST" --port "$PGPORT" --username "$PGUSER" --dbname "$PGDATABASE")
  else
    local_psql+=(--username "$POSTGRES_USER" --dbname "$POSTGRES_DB")
  fi

  "${local_psql[@]}" <<'SQL'
\getenv app_user APP_DB_USER
\getenv app_pw APP_DB_PASSWORD
\getenv mig_user MIGRATE_DB_USER
\getenv mig_pw MIGRATE_DB_PASSWORD
\getenv db POSTGRES_DB
\getenv boot POSTGRES_USER
\getenv provision_target PROVISION_TARGET
SET password_encryption = 'scram-sha-256';
SET client_min_messages = warning;
BEGIN;
SELECT set_config('corpus.provision_target', :'provision_target', true) AS provision_target_setting \gset
SELECT set_config('corpus.boot_user', :'boot', true) AS boot_user_setting \gset
SELECT (:'provision_target' = 'supabase-staging') AS managed_mode \gset

-- Fail closed before changing anything: PostgreSQL 16 role-membership options, and Annex A applied.
DO $$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::int < 160000
     OR (SELECT count(*) FROM pg_catalog.pg_attribute
          WHERE attrelid = 'pg_catalog.pg_auth_members'::regclass
            AND attname IN ('inherit_option', 'set_option') AND NOT attisdropped) <> 2 THEN
    RAISE EXCEPTION 'PostgreSQL 16 or later is required (GRANT ... WITH INHERIT FALSE, SET TRUE); this server is %',
      pg_catalog.current_setting('server_version');
  END IF;
  IF current_setting('corpus.provision_target', true) = 'supabase-staging' THEN
    IF current_user IS DISTINCT FROM current_setting('corpus.boot_user')
       OR current_setting('corpus.boot_user') <> 'postgres' THEN
      RAISE EXCEPTION 'supabase-staging mode must connect as the managed admin role postgres';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
       WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'supabase-staging mode refuses a superuser or BYPASSRLS admin';
    END IF;
  END IF;
  IF pg_catalog.to_regprocedure('public.corpus_contract_relations()') IS NULL
     OR pg_catalog.to_regprocedure('public.corpus_contract_routines()') IS NULL THEN
    RAISE EXCEPTION 'Annex A is not applied: run 15-apply-annex-a.sh first';
  END IF;
  -- FA-DATA-002-DEPLOY-001: without 007's function and an enabled corpus_embeddings_monotonic trigger,
  -- the owner check and the EXECUTE reset below never see enforce_embedding_classification().
  IF pg_catalog.to_regprocedure('public.enforce_embedding_classification()') IS NULL
     OR NOT EXISTS (
          SELECT 1
            FROM pg_catalog.pg_trigger t
            JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname = 'corpus_embeddings'
             AND t.tgname = 'corpus_embeddings_monotonic'
             AND NOT t.tgisinternal
             AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'enforce_embedding_classification() or trigger corpus_embeddings_monotonic is absent or disabled: re-apply 007/008 with 15-apply-annex-a.sh';
  END IF;
  -- 004 creates the draft gate's reader role (#51 R1 D-3); the schema grant below names it.
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'corpus_authority_reader') THEN
    RAISE EXCEPTION 'Annex A 004 is not applied (no corpus_authority_reader): run 15-apply-annex-a.sh first';
  END IF;
  -- 005 creates the research reader role and its views, and narrows corpus_reader (FA-D5-003, FA-DATA-003). Roles
  -- are cluster-wide, so the view (per database) is checked as well.
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'corpus_research_reader')
     OR pg_catalog.to_regclass('public.v_research_judgment') IS NULL THEN
    RAISE EXCEPTION 'Annex A 005 is not applied (no corpus_research_reader or v_research_judgment): run 15-apply-annex-a.sh first';
  END IF;
END
$$;
-- F05 plan D20: every Annex A view is in the inventory, or nothing below runs.
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(c.oid::regclass::text, ', ' ORDER BY c.relname)
    INTO missing
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
     AND c.oid NOT IN (SELECT a::oid FROM public.corpus_contract_relations() a)
     AND (c.relname LIKE 'v\_authority\_%' OR c.relname LIKE 'v\_research\_%'
          OR (c.relkind IN ('v', 'm') AND EXISTS (
                SELECT FROM pg_rewrite rw
                  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = rw.oid
                 WHERE rw.ev_class = c.oid
                   AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> c.oid
                   AND d.refobjid IN (SELECT a::oid FROM public.corpus_contract_relations() a))));
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'an Annex A view is missing from corpus_contract_relations(): % (re-apply 004 and 005 with 15-apply-annex-a.sh)', missing;
  END IF;
END
$$;

SELECT 'CREATE ROLE corpus_clients NOLOGIN'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'corpus_clients') \gexec
SELECT format('CREATE ROLE %I', :'mig_user')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'mig_user') \gexec
SELECT format('CREATE ROLE %I', :'app_user')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'app_user') \gexec

-- A non-superuser cannot mention SUPERUSER, REPLICATION, or BYPASSRLS in ALTER ROLE, even to
-- clear them. Managed mode sets the attributes it is allowed to set; the check below refuses
-- the role if a privileged attribute remains. The superuser path still clears them here.
\if :managed_mode
ALTER ROLE corpus_clients WITH NOLOGIN NOCREATEDB NOCREATEROLE;
ALTER ROLE :"mig_user" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT PASSWORD :'mig_pw';
ALTER ROLE :"app_user" WITH LOGIN NOCREATEDB NOCREATEROLE INHERIT PASSWORD :'app_pw';
\else
ALTER ROLE corpus_clients WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE :"mig_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  INHERIT PASSWORD :'mig_pw';
ALTER ROLE :"app_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  INHERIT PASSWORD :'app_pw';
\endif
-- corpus_writer is reachable from the runtime role by SET ROLE (below), so it may carry nothing 001 does
-- not give it: no privileged attribute, no membership (pg_execute_server_program, a superuser, ...).
-- Its LOGIN attribute is 001's and stays; pg_hba.conf admits only corpus_clients members over TCP.
\if :managed_mode
ALTER ROLE corpus_writer WITH NOCREATEDB NOCREATEROLE NOINHERIT;
\else
ALTER ROLE corpus_writer WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
\endif
-- GRANTED BY each membership's own grantor: a plain REVOKE would only remove grants made as this role.
SELECT format('REVOKE %I FROM corpus_writer GRANTED BY %I CASCADE', g.rolname, pg_get_userbyid(m.grantor))
  FROM pg_auth_members m
  JOIN pg_roles g ON g.oid = m.roleid
  JOIN pg_roles u ON u.oid = m.member
 WHERE u.rolname = 'corpus_writer' \gexec

-- An existing role may carry other memberships (pg_read_server_files, pg_write_all_data, ...).
-- The runtime role's corpus_writer membership is kept (a re-run must not revoke it) and its options
-- are set again just below.
SELECT format('REVOKE %I FROM %I', g.rolname, u.rolname)
  FROM pg_auth_members m
  JOIN pg_roles g ON g.oid = m.roleid
  JOIN pg_roles u ON u.oid = m.member
 WHERE u.rolname IN (:'app_user', :'mig_user') AND g.rolname <> 'corpus_clients'
   AND NOT (g.rolname = 'corpus_writer' AND u.rolname = :'app_user') \gexec
GRANT corpus_clients TO :"mig_user", :"app_user";
-- Annex A publishing (D14): SET ROLE corpus_writer only, never its rights by inheritance.
GRANT corpus_writer TO :"app_user" WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
-- C-03. These roles exist only after 009 and 013. Annex-only databases skip both grants.
-- SET TRUE, INHERIT FALSE: the login can enter the role for one transaction and does not
-- carry its privileges otherwise. A re-run revokes the membership above, then grants it again.
SELECT format('GRANT app_runtime TO %I WITH ADMIN FALSE, INHERIT FALSE, SET TRUE', :'app_user')
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') \gexec
SELECT format('GRANT p6_service TO %I WITH ADMIN FALSE, INHERIT FALSE, SET TRUE', :'app_user')
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'p6_service') \gexec

-- Database: only corpus_clients may connect; nobody but the superuser may CREATE (schemas,
-- trusted extensions) or use TEMP.
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE ALL ON DATABASE :"db" FROM :"app_user", :"mig_user" CASCADE;
GRANT CONNECT ON DATABASE :"db" TO corpus_clients;

-- Schema public: usage for clients, CREATE for the migration role only.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM :"app_user", :"mig_user" CASCADE;
GRANT USAGE ON SCHEMA public TO corpus_clients;
GRANT CREATE ON SCHEMA public TO :"mig_user";
-- The Annex A roles' own grants (003: corpus_writer's DML and publication functions, 001: the
-- reader's v_* views, 004: the draft gate reader's v_authority_* views and corpus_metadata, 005: the
-- research reader's v_research_* views, three v_authority_* views and corpus_metadata) need the schema
-- too, now that PUBLIC no longer has it.
GRANT USAGE ON SCHEMA public TO corpus_writer, corpus_reader, corpus_authority_reader, corpus_research_reader;

-- Application objects belong to the migration role (pre-F30 installs created them as the
-- superuser). Extension members, sequences owned by a table column, and the Annex A relations (owned
-- by the superuser, which applied them) are left alone; ALTER TABLE ... OWNER moves a table's
-- indexes and owned sequences with it.
SELECT set_config('corpus.mig_user', :'mig_user', false) AS mig_user_setting \gset
-- PG16 records the creator's ADMIN membership with INHERIT false and SET false, granted by
-- the bootstrap superuser. ADMIN TRUE on a self-grant is rejected. A second membership,
-- granted by this admin, carries INHERIT and SET so ownership transfer and default
-- privileges are allowed. It is revoked before the checks, and the ADMIN membership stays.
DO $$
BEGIN
  IF current_setting('corpus.provision_target', true) IS DISTINCT FROM 'supabase-staging' THEN
    RETURN;
  END IF;
  EXECUTE format(
    'GRANT %I TO %I WITH INHERIT TRUE, SET TRUE',
    current_setting('corpus.mig_user'), current_user);
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
      JOIN pg_catalog.pg_roles u ON u.oid = m.member
     WHERE g.rolname = 'app_migrator' AND u.rolname = current_user AND m.admin_option
  ) THEN
    EXECUTE format('GRANT app_migrator TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  END IF;
END
$$;
DO $$
DECLARE
  r record;
  mig text := current_setting('corpus.mig_user');
  mig_oid oid := (SELECT oid FROM pg_roles WHERE rolname = current_setting('corpus.mig_user'));
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS rel, c.relkind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND c.relowner <> mig_oid
       AND c.oid NOT IN (SELECT a::oid FROM public.corpus_contract_relations() a)
       AND NOT EXISTS (SELECT FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
       AND NOT (c.relkind = 'S' AND EXISTS (
                SELECT FROM pg_depend d
                 WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                   AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')))
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                     WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
      r.rel, mig);
  END LOOP;
  FOR r IN
    SELECT t.oid::regtype AS typ, t.typtype
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd') AND t.typowner <> mig_oid
       AND NOT EXISTS (SELECT FROM pg_depend d
                        WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.typ, mig);
  END LOOP;
END
$$;

-- Runtime role: DML only, on existing and future objects of the migration role. The REVOKEs also
-- clear any direct grant on an Annex A relation; the GRANT loops cover what GRANT ... ON ALL TABLES /
-- ALL SEQUENCES IN SCHEMA public did, except the Annex A relations and the sequences they own (the
-- runtime role reaches Annex A only as corpus_writer, through a publication). Then every Annex A
-- relation, sequence and routine is reset for the application roles, corpus_clients and PUBLIC.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"app_user" CASCADE;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"app_user" CASCADE;
SELECT set_config('corpus.app_user', :'app_user', false) AS app_user_setting \gset
DO $$
DECLARE
  r record;
  app text := current_setting('corpus.app_user');
  mig text := current_setting('corpus.mig_user');
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS rel
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND c.oid NOT IN (SELECT a::oid FROM public.corpus_contract_relations() a)
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %s TO %I', r.rel, app);
  END LOOP;
  FOR r IN
    SELECT c.oid::regclass AS rel
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S'
       AND NOT EXISTS (SELECT FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                          AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
                          AND d.refobjid IN (SELECT a::oid FROM public.corpus_contract_relations() a))
  LOOP
    EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %s TO %I', r.rel, app);
  END LOOP;
  -- Nothing of Annex A is ever granted to the application roles, their group or PUBLIC (re-audit D2:
  -- a grant through corpus_clients or PUBLIC is reset here, not just refused by the check below).
  -- CASCADE (re-audit L1): a grant one of them passed on WITH GRANT OPTION goes with it.
  FOR r IN SELECT a AS rel FROM public.corpus_contract_relations() a LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM %I, %I, corpus_clients, PUBLIC CASCADE', r.rel, app, mig);
  END LOOP;
  FOR r IN
    SELECT s.oid::regclass AS seq
      FROM pg_class s
      JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid
                      AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
     WHERE s.relkind = 'S' AND d.refobjid IN (SELECT a::oid FROM public.corpus_contract_relations() a)
  LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I, %I, corpus_clients, PUBLIC CASCADE', r.seq, app, mig);
  END LOOP;
  -- Re-audit D1: EXECUTE on the Annex A routines. PUBLIC only where the DDL itself keeps it from PUBLIC
  -- (public_execute false); corpus_writer's and corpus_declassify's grants are the DDL's and stay.
  FOR r IN SELECT f.routine, f.public_execute FROM public.corpus_contract_routines() f LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I, %I, corpus_clients CASCADE', r.routine, app, mig);
    IF NOT r.public_execute THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC CASCADE', r.routine);
    END IF;
  END LOOP;
END
$$;
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig_user" IN SCHEMA public REVOKE ALL ON TABLES FROM :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig_user" IN SCHEMA public REVOKE ALL ON SEQUENCES FROM :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"mig_user" IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :"app_user";

-- Re-audit L2: the bootstrap superuser applies Annex A (and later DDL), so a default privilege of it
-- would hand every object it creates afterwards to whoever it names. None may name an application
-- role or corpus_clients, and no default table or sequence grant may go to PUBLIC; functions keep
-- PostgreSQL's default EXECUTE for PUBLIC (header). Schema public first, then every other default of
-- the role, global or in another schema.
ALTER DEFAULT PRIVILEGES FOR ROLE :"boot" IN SCHEMA public
  REVOKE ALL ON TABLES FROM :"app_user", :"mig_user", corpus_clients, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE :"boot" IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM :"app_user", :"mig_user", corpus_clients, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE :"boot" IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM :"app_user", :"mig_user", corpus_clients;
SELECT set_config('corpus.boot_user', :'boot', false) AS boot_user_setting \gset
DO $$
DECLARE
  r record;
  boot text := current_setting('corpus.boot_user');
  app text := current_setting('corpus.app_user');
  mig text := current_setting('corpus.mig_user');
BEGIN
  FOR r IN
    SELECT n.nspname, d.defaclobjtype AS objtype
      FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
     WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = boot)
       AND d.defaclobjtype IN ('r', 'S', 'f', 'T', 'n')
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s REVOKE ALL ON %s FROM %I, %I, corpus_clients%s',
      boot,
      CASE WHEN r.nspname IS NULL THEN '' ELSE format('IN SCHEMA %I', r.nspname) END,
      CASE r.objtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS'
                     WHEN 'T' THEN 'TYPES' ELSE 'SCHEMAS' END,
      app, mig,
      CASE WHEN r.objtype IN ('r', 'S') THEN ', PUBLIC' ELSE '' END);
  END LOOP;
END
$$;

-- Large objects live outside the tables' grants; the app never uses them, so only the superuser
-- may create them (re-audit D8). On managed Postgres the catalog owner is the platform
-- superuser, which this admin is not. insufficient_privilege is ignored only in that mode.
-- The application roles still receive no large-object grant from this script.
DO $$
BEGIN
  REVOKE EXECUTE ON FUNCTION lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea),
    lo_import(text), lo_import(text, oid) FROM PUBLIC;
EXCEPTION
  WHEN insufficient_privilege THEN
    IF current_setting('corpus.provision_target', true) IS DISTINCT FROM 'supabase-staging' THEN
      RAISE;
    END IF;
END
$$;

-- Drop only the membership this admin granted itself. The ADMIN membership, granted by the
-- bootstrap superuser, stays so the next run can still change the role's password.
DO $$
BEGIN
  IF current_setting('corpus.provision_target', true) IS DISTINCT FROM 'supabase-staging' THEN
    RETURN;
  END IF;
  EXECUTE format(
    'REVOKE %I FROM %I GRANTED BY %I',
    current_setting('corpus.mig_user'), current_user, current_user);
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
      JOIN pg_catalog.pg_roles u ON u.oid = m.member
     WHERE g.rolname = 'app_migrator'
       AND u.rolname = current_user
       AND pg_catalog.pg_get_userbyid(m.grantor) = current_user
  ) THEN
    EXECUTE format('REVOKE app_migrator FROM %I GRANTED BY %I', current_user, current_user);
  END IF;
END
$$;

-- Fail closed (D14, D25, re-audit D1): the result, not just the statements above. Exactly what it
-- covers is listed in the header; any surprise (a membership granted by another grantor, an Annex A
-- relation or routine that changed hands, a privilege reaching an application role some other way)
-- rolls the whole run back. has_*_privilege counts direct grants, PUBLIC and roles a role inherits
-- from; a membership with INHERIT FALSE does not count.
DO $$
DECLARE
  app text := current_setting('corpus.app_user');
  mig text := current_setting('corpus.mig_user');
  problem text;
BEGIN
  SELECT string_agg(format('%s in %s (inherit=%s set=%s admin=%s)', u.rolname, g.rolname,
                           m.inherit_option, m.set_option, m.admin_option), '; ')
    INTO problem
    FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid
    JOIN pg_roles u ON u.oid = m.member
   WHERE u.rolname IN (app, mig)
     AND NOT (g.rolname = 'corpus_clients' AND NOT m.admin_option)
     AND NOT (g.rolname = 'corpus_writer' AND u.rolname = app
              AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option)
     AND NOT (g.rolname IN ('app_runtime', 'p6_service') AND u.rolname = app
              AND NOT m.inherit_option AND m.set_option AND NOT m.admin_option);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected role membership: %', problem;
  END IF;
  IF (SELECT count(*) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
       WHERE g.rolname = 'corpus_writer' AND u.rolname = app) <> 1 THEN
    RAISE EXCEPTION 'the runtime role must hold exactly one corpus_writer membership';
  END IF;
  -- Codex P1 (#50): what SET ROLE corpus_writer would hand the runtime role.
  SELECT concat_ws(' ', CASE WHEN rolsuper THEN 'SUPERUSER' END, CASE WHEN rolcreatedb THEN 'CREATEDB' END,
                   CASE WHEN rolcreaterole THEN 'CREATEROLE' END, CASE WHEN rolreplication THEN 'REPLICATION' END,
                   CASE WHEN rolbypassrls THEN 'BYPASSRLS' END)
    INTO problem
    FROM pg_roles WHERE rolname = 'corpus_writer';
  IF problem <> '' THEN
    RAISE EXCEPTION 'corpus_writer holds a privileged attribute: %', problem;
  END IF;
  SELECT string_agg(format('%s (granted by %s)', g.rolname, pg_get_userbyid(m.grantor)), '; ')
    INTO problem
    FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid
    JOIN pg_roles u ON u.oid = m.member
   WHERE u.rolname = 'corpus_writer';
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'corpus_writer is a member of another role: %', problem;
  END IF;
  -- Managed mode cannot clear SUPERUSER, REPLICATION, or BYPASSRLS. Refuse them on the
  -- application roles either way, so a pre-existing privileged role does not survive.
  SELECT string_agg(format('%s %s', r.rolname, concat_ws(' ',
                       CASE WHEN r.rolsuper THEN 'SUPERUSER' END,
                       CASE WHEN r.rolreplication THEN 'REPLICATION' END,
                       CASE WHEN r.rolbypassrls THEN 'BYPASSRLS' END,
                       CASE WHEN r.rolcreatedb THEN 'CREATEDB' END,
                       CASE WHEN r.rolcreaterole THEN 'CREATEROLE' END)), '; ')
    INTO problem
    FROM pg_roles r
   WHERE r.rolname IN (app, mig, 'corpus_clients')
     AND (r.rolsuper OR r.rolreplication OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'an application role holds a privileged attribute: %', problem;
  END IF;
  SELECT string_agg(format('%s owned by %s', c.oid::regclass, o.rolname), '; ')
    INTO problem
    FROM public.corpus_contract_relations() a
    JOIN pg_class c ON c.oid = a
    JOIN pg_roles o ON o.oid = c.relowner
   WHERE NOT (
     (current_setting('corpus.provision_target', true) IS DISTINCT FROM 'supabase-staging' AND o.rolsuper)
     OR (current_setting('corpus.provision_target', true) = 'supabase-staging'
         AND o.rolname = current_setting('corpus.boot_user')
         AND NOT o.rolsuper AND NOT o.rolbypassrls)
   );
  IF problem IS NOT NULL THEN
    IF current_setting('corpus.provision_target', true) = 'supabase-staging' THEN
      RAISE EXCEPTION 'an Annex A relation is not owned by the managed admin role: %', problem;
    END IF;
    RAISE EXCEPTION 'an Annex A relation is not owned by a superuser: %', problem;
  END IF;
  -- Owners first: a role that owned an Annex A routine (corpus_contract_relations() or
  -- corpus_contract_routines() included) could redefine it.
  SELECT string_agg(format('%s owned by %s', f.routine, o.rolname), '; ')
    INTO problem
    FROM public.corpus_contract_routines() f
    JOIN pg_proc p ON p.oid = f.routine
    JOIN pg_roles o ON o.oid = p.proowner
   WHERE NOT (
     (current_setting('corpus.provision_target', true) IS DISTINCT FROM 'supabase-staging' AND o.rolsuper)
     OR (current_setting('corpus.provision_target', true) = 'supabase-staging'
         AND o.rolname = current_setting('corpus.boot_user')
         AND NOT o.rolsuper AND NOT o.rolbypassrls)
   );
  IF problem IS NOT NULL THEN
    IF current_setting('corpus.provision_target', true) = 'supabase-staging' THEN
      RAISE EXCEPTION 'an Annex A function is not owned by the managed admin role: %', problem;
    END IF;
    RAISE EXCEPTION 'an Annex A function is not owned by a superuser: %', problem;
  END IF;
  SELECT string_agg(DISTINCT format('%s on %s', u.n, r.rel), '; ')
    INTO problem
    FROM (SELECT a AS rel FROM public.corpus_contract_relations() a) r
   CROSS JOIN (VALUES (app), (mig), ('corpus_clients'), ('public')) u(n)
   WHERE has_table_privilege(u.n, r.rel, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(u.n, r.rel, 'SELECT,INSERT,UPDATE,REFERENCES');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'an application role, corpus_clients or PUBLIC holds a privilege on an Annex A relation: %', problem;
  END IF;
  SELECT string_agg(DISTINCT format('%s on %s', u.n, s.oid::regclass), '; ')
    INTO problem
    FROM pg_class s
    JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid
                    AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
   CROSS JOIN (VALUES (app), (mig), ('corpus_clients'), ('public')) u(n)
   WHERE s.relkind = 'S' AND d.refobjid IN (SELECT a::oid FROM public.corpus_contract_relations() a)
     AND (pg_catalog.pg_get_userbyid(s.relowner) = u.n OR has_sequence_privilege(u.n, s.oid, 'USAGE,SELECT,UPDATE'));
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'an application role owns or holds a privilege on an Annex A sequence: %', problem;
  END IF;
  -- Re-audit D1: EXECUTE on an Annex A routine the DDL keeps from PUBLIC. The one routine PUBLIC may
  -- execute by design (001's trigger function) is left out: every role holds it through PUBLIC.
  SELECT string_agg(format('%s may execute %s', u.n, f.routine), '; ')
    INTO problem
    FROM public.corpus_contract_routines() f
   CROSS JOIN (VALUES (app), (mig), ('corpus_clients'), ('public')) u(n)
   WHERE NOT f.public_execute AND has_function_privilege(u.n, f.routine, 'EXECUTE');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'an application role, corpus_clients or PUBLIC may execute an Annex A routine: %', problem;
  END IF;
END
$$;

-- C-03. Annex-only databases have not applied 013, so the function is absent and this is a no-op.
-- Roles are cluster-wide; the check is the function and the tables in THIS database.
DO $$
DECLARE
  app text := current_setting('corpus.app_user');
  mig text := current_setting('corpus.mig_user');
  problem text;
BEGIN
  IF pg_catalog.to_regprocedure('public.app_firm_id()') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE rolname = 'app_runtime'
       AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcanlogin
       AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication
  ) THEN
    RAISE EXCEPTION 'app_runtime is missing or holds a privileged attribute';
  END IF;
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname)
    INTO problem
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_roles o ON o.oid = c.relowner
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND o.rolname = 'app_runtime';
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'app_runtime owns a table: %', problem;
  END IF;
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname)
    INTO problem
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_roles o ON o.oid = c.relowner
   WHERE n.nspname = 'public'
     AND c.relkind = 'r'
     AND c.relname IN (
       'feature_flags', 'firm_feature_overrides', 'firm_decisions_register', 'idempotency_keys',
       'change_proposals', 'master_versions', 'master_knowledge'
     )
     AND (
       NOT c.relrowsecurity OR NOT c.relforcerowsecurity
       OR o.rolname NOT IN (mig, 'app_migrator')
       OR o.rolname IN ('app_runtime', app)
       OR o.rolbypassrls OR o.rolsuper
     );
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'tenant tables are missing forced RLS or are owned by the runtime role: %', problem;
  END IF;
  -- A permissive USING (true) on a tenant table would ignore the firm. Shared corpus policies
  -- are not in this list.
  SELECT string_agg(format('%s.%s', c.relname, pol.polname), ', ' ORDER BY c.relname, pol.polname)
    INTO problem
    FROM pg_catalog.pg_policy pol
    JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'feature_flags', 'firm_feature_overrides', 'firm_decisions_register', 'idempotency_keys',
       'change_proposals', 'master_versions', 'master_knowledge'
     )
     AND pol.polpermissive
     AND (
       pol.polqual IS NULL
       OR pg_catalog.pg_get_expr(pol.polqual, pol.polrelid) IN ('true', '(true)')
       OR pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) IN ('true', '(true)')
     );
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'a tenant policy is USING true: %', problem;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles granted ON granted.oid = m.roleid
      JOIN pg_catalog.pg_roles member ON member.oid = m.member
     WHERE member.rolname = app
       AND granted.rolname = 'app_runtime'
       AND m.inherit_option IS FALSE
       AND m.set_option IS TRUE
       AND m.admin_option IS FALSE
  ) THEN
    RAISE EXCEPTION 'app login is missing SET-only membership of app_runtime';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles granted ON granted.oid = m.roleid
      JOIN pg_catalog.pg_roles member ON member.oid = m.member
     WHERE member.rolname = app
       AND granted.rolname = 'p6_service'
       AND m.inherit_option IS FALSE
       AND m.set_option IS TRUE
       AND m.admin_option IS FALSE
  ) THEN
    RAISE EXCEPTION 'app login is missing SET-only membership of p6_service';
  END IF;
END
$$;

COMMIT;
SQL
  if [[ $generated_passwords -eq 1 ]]; then
    publish_password_file "$PROVISION_PASSWORD_OUT"
  fi
  echo "provision-roles: roles ${MIGRATE_DB_USER} (schema owner) and ${APP_DB_USER} (runtime DML) ready in ${POSTGRES_DB}"
)

provision_corpus_roles
