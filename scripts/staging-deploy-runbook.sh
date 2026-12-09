#!/usr/bin/env bash
# Staging precondition order from E2E R2. Each step re-runs every earlier
# check. A state file is a log only: a pre-seeded "passed" status is ignored.
#   terraform-stage-1 -> pg-roles -> env -> preflight -> firestore ->
#   restricted-labels-dry-run -> restricted-labels-apply -> restricted-labels-verify ->
#   convert-copies-dry-run -> convert-copies-apply -> convert-copies-verify ->
#   firestore-rules -> functions -> load-balancer -> vercel-build
# --project and --profile select the Firebase project and the deploy profile.
# pg-roles does not connect. Staging Supabase (legal-os-staging) is the only
# place that runs provision-roles.sh with PROVISION_TARGET=supabase-staging.
# Production (sikander-legal-os-prod) uses a real superuser host and does not.
# --apply is refused wherever it appears. Each backfill apply step is not that
# flag: executing it needs --confirm set to the same project id. A later step
# can print the apply command without that confirmation.
# firestore-rules re-runs both dry-runs against the named project. An emulator
# host in the environment refuses that step. It prints the deploy command only
# when both checkers exit 0: pending, skipped, unlabeled, blocked, and left are
# all 0. --marker is the label re-dry-run.
# --convert-marker is the convert backfill re-dry-run. Printing the rules
# command does not need --confirm. This script does not call terraform apply,
# psql, firebase deploy, or next build. A resume immediately after SIGKILL
# can hit a Firestore transaction lock timeout. Wait about 20 seconds and
# retry the same cursor.
# Firestore READY and TTL ACTIVE are live gcloud reads. The load balancer
# describes the api function before it prints a backend command.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for arg in "$@"; do
  if [ "$arg" = "--apply" ]; then
    echo "deploy hold is in force; refusing live apply" >&2
    exit 3
  fi
done
STEP=""
STATE=""
PROJECT="${GCLOUD_PROJECT:-sikander-legal-os-stg}"
PROFILE="${SIKANDER_DEPLOY_PROFILE:-staging}"
FUNCTIONS_ENV=""
CONFIRM=""
MARKER=""
CONVERT_MARKER=""
ALLOW_PRODUCTION=0
while [ $# -gt 0 ]; do
  case "$1" in
    --step) STEP="$2"; shift 2 ;;
    --state) STATE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --functions-env) FUNCTIONS_ENV="$2"; shift 2 ;;
    --confirm) CONFIRM="$2"; shift 2 ;;
    --marker) MARKER="$2"; shift 2 ;;
    --convert-marker) CONVERT_MARKER="$2"; shift 2 ;;
    --allow-production) ALLOW_PRODUCTION=1; shift ;;
    --dry-run) shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$STEP" ] || [ -z "$STATE" ] || [ -z "$PROJECT" ] || [ -z "$PROFILE" ]; then
  echo "usage: staging-deploy-runbook.sh --step <name> --state <file> [--project id] [--profile name]" >&2
  exit 2
fi

record_step() {
  python3 - "$STATE" "$1" <<'PY'
import json
import sys
from pathlib import Path

state_path = Path(sys.argv[1])
step = sys.argv[2]
raw = state_path.read_text(encoding="utf-8") if state_path.exists() else ""
try:
    data = json.loads(raw) if raw.strip() else {}
except json.JSONDecodeError:
    data = {}
if not isinstance(data, dict):
    data = {}
data[step] = {"status": "passed", "mode": "check"}
state_path.parent.mkdir(parents=True, exist_ok=True)
state_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
print(f"recorded step {step}")
PY
}

require_restricted_label_project() {
  python3 - "$ROOT" "$PROJECT" "$ALLOW_PRODUCTION" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
allow_production = sys.argv[3] == "1"
manifest_path = root / "infra/deploy-manifest.json"
try:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
except (OSError, json.JSONDecodeError):
    print("deploy manifest project ids are unusable", file=sys.stderr)
    sys.exit(1)
environments = manifest.get("environments") if isinstance(manifest, dict) else None
if not isinstance(environments, dict):
    print("deploy manifest project ids are unusable", file=sys.stderr)
    sys.exit(1)

def project_id(name: str) -> str:
    entry = environments.get(name)
    if not isinstance(entry, dict):
        print("deploy manifest project ids are unusable", file=sys.stderr)
        sys.exit(1)
    value = entry.get("gcpProjectId")
    if not isinstance(value, str) or value == "" or value != value.strip():
        print("deploy manifest project ids are unusable", file=sys.stderr)
        sys.exit(1)
    return value

staging = project_id("staging")
production = project_id("production")
if staging == production:
    print("deploy manifest project ids are unusable", file=sys.stderr)
    sys.exit(1)
if project == staging:
    sys.exit(0)
if project == production:
    if not allow_production:
        print("production project refused without --allow-production", file=sys.stderr)
        sys.exit(1)
    sys.exit(0)
print("project is not on the restricted-row label allowlist", file=sys.stderr)
sys.exit(1)
PY
}

run_named() {
  local name="$1"
  case "$name" in
    terraform-stage-1)
      python3 - "$ROOT" "$PROJECT" <<'PY'
import sys
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
required = ["variables.tf", "iam.tf", "database.tf", "alerts.tf"]
base = root / "infra/terraform"
for name in required:
    if not (base / name).is_file():
        print(f"missing infra/terraform/{name}", file=sys.stderr)
        sys.exit(1)
print(f"terraform apply stage 1 project={project}")
print("terraform stage 1 was not applied")
PY
      ;;
    pg-roles)
      python3 - "$ROOT" <<'PY'
import sys
from pathlib import Path

root = Path(sys.argv[1])
roles = root / "corpus_service/docker/postgres/provision-roles.sh"
if not roles.is_file():
    print("missing provision-roles.sh", file=sys.stderr)
    sys.exit(1)
print("pg roles: bash corpus_service/docker/postgres/provision-roles.sh")
order = [
    "corpus_service/init.sql",
    "postgres/ddl/001_corpus_contract.sql",
    "postgres/ddl/003_corpus_publication.sql",
    "postgres/ddl/004_authority_read_views.sql",
    "postgres/ddl/005_research_reader.sql",
    "postgres/ddl/006_research_terms.sql",
    "postgres/ddl/007_classification_coverage.sql",
    "postgres/ddl/008_classification_inventory.sql",
    "postgres/ddl/002_platform.sql",
    "postgres/ddl/009_p6_master.sql",
    "postgres/ddl/010_p6_learners_flag.sql",
    "postgres/ddl/011_p6_actor_key.sql",
    "postgres/ddl/013_row_level_security.sql",
]
for rel in order:
    path = root / rel
    if not path.is_file():
        print(f"missing {rel}", file=sys.stderr)
        sys.exit(1)
    print(rel)
unexpected = sorted(p.name for p in (root / "postgres/ddl").glob("012*.sql"))
if unexpected:
    print("unexpected platform migration file", file=sys.stderr)
    sys.exit(1)
print("ddl order checked; SQL was not applied")
print("app login is granted app_runtime and p6_service WITH INHERIT FALSE, SET TRUE when those roles exist")
print("supabase-staging mode is staging-only: PROVISION_TARGET=supabase-staging")
print("that mode reads PROVISION_DSN and does not print it; the host must be a Supabase host")
print("the managed admin role postgres is the owner of record and is not a superuser")
print("production sikander-legal-os-prod uses a real superuser host and does not set PROVISION_TARGET")
print("the mode is refused for a production profile or project, and for a non-Supabase host")
PY
      ;;
    env)
      python3 - "$ROOT" "$PROJECT" "$PROFILE" "$FUNCTIONS_ENV" <<'PY'
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

root = Path(sys.argv[1])
project = sys.argv[2]
profile = sys.argv[3].strip().lower()
override = sys.argv[4]
env_file = Path(override) if override else root / f"functions/.env.{project}"
if not env_file.is_file():
    print("functions env file missing", file=sys.stderr)
    sys.exit(1)
values = {}
for raw in env_file.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, val = line.split("=", 1)
    values[key.strip()] = val.strip()

def refuse(name: str) -> None:
    print(f"{name} refused", file=sys.stderr)
    sys.exit(1)

if values.get("SIKANDER_DEPLOY_PROFILE", "").strip().lower() != profile:
    refuse("SIKANDER_DEPLOY_PROFILE")
if values.get("SIKANDER_INGRESS_SETTINGS") != "ALLOW_INTERNAL_AND_GCLB":
    refuse("SIKANDER_INGRESS_SETTINGS")
if values.get("TRUSTED_PROXY_HOPS") != "1":
    refuse("TRUSTED_PROXY_HOPS")
origin = values.get("SIKANDER_CONSOLE_ALLOWED_ORIGINS", "")
parts = [part.strip() for part in origin.split(",") if part.strip()]
if not parts:
    refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
for item in parts:
    if "*" in item or any(ch.isspace() for ch in item):
        refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    parsed = urlparse(item)
    if parsed.scheme != "https" or not parsed.hostname:
        refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    if parsed.path not in ("", "/"):
        refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
    if profile in ("production", "prod"):
        host = parsed.hostname.lower().rstrip(".")
        labels = [label for label in host.split(".") if label]
        if not labels or labels[-1] == "example":
            refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")
        for reserved in ("example.com", "example.net", "example.org"):
            if host == reserved or host.endswith("." + reserved):
                refuse("SIKANDER_CONSOLE_ALLOWED_ORIGINS")

missing = []
if os.environ.get("SIKANDER_PERSISTENCE_MODE", "").strip() != "firestore":
    missing.append("SIKANDER_PERSISTENCE_MODE")
for name in (
    "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
    "NEXT_PUBLIC_FIREBASE_API_KEY",
    "SIKANDER_DOCUMENT_OBJECT_BACKEND",
    "SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY",
):
    if os.environ.get(name, "").strip() == "":
        missing.append(name)
auth = os.environ.get("SIKANDER_AUTH_MODE", "").strip()
if auth == "insecure-dev":
    print("refusing SIKANDER_AUTH_MODE=insecure-dev", file=sys.stderr)
    sys.exit(1)
if auth not in ("", "firebase"):
    print("SIKANDER_AUTH_MODE refused", file=sys.stderr)
    sys.exit(1)
if missing:
    for name in missing:
        print(f"{name} missing", file=sys.stderr)
    sys.exit(1)
print("env names set")
PY
      ;;
    preflight)
      python3 "$ROOT/ci_gates/check_deploy_contract.py" --validate-profile-project --profile "$PROFILE" --project-id "$PROJECT"
      echo "preflight command (not executed): bash scripts/deploy-preflight.sh --profile ${PROFILE} --project-id ${PROJECT}"
      ;;
    firestore)
      bash "$ROOT/scripts/apply-firestore-ttl.sh" --check --project "$PROJECT"
      ;;
    restricted-labels-dry-run)
      require_restricted_label_project
      if [ "$ALLOW_PRODUCTION" = "1" ]; then
        echo "restricted-row label dry-run (not executed): npm run backfill:restricted-row-labels -- --project ${PROJECT} --allow-production --confirm ${PROJECT}"
      else
        echo "restricted-row label dry-run (not executed): npm run backfill:restricted-row-labels -- --project ${PROJECT}"
      fi
      ;;
    restricted-labels-apply)
      require_restricted_label_project
      production_flag=""
      if [ "$ALLOW_PRODUCTION" = "1" ]; then
        production_flag=" --allow-production"
      fi
      marker_flag=""
      if [ -n "$MARKER" ]; then
        marker_flag=" --marker ${MARKER}"
      fi
      if [ "$CONFIRM" != "$PROJECT" ]; then
        if [ "$name" = "$STEP" ]; then
          echo "restricted-row label apply needs the operator confirmation" >&2
          exit 1
        fi
      fi
      echo "restricted-row label apply (not executed): npm run backfill:restricted-row-labels -- --project ${PROJECT} --apply --confirm ${PROJECT}${production_flag}${marker_flag}"
      ;;
    restricted-labels-verify)
      require_restricted_label_project
      if [ -z "$MARKER" ]; then
        echo "restricted-row label marker refused: missing" >&2
        exit 1
      fi
      "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-restricted-label-marker.ts" --project "$PROJECT" --marker "$MARKER" --static
      ;;
    convert-copies-dry-run)
      require_restricted_label_project
      if [ "$ALLOW_PRODUCTION" = "1" ]; then
        echo "convert backfill dry-run (not executed): npm run backfill:convert-document-copies -- --project ${PROJECT} --allow-production --confirm ${PROJECT}"
      else
        echo "convert backfill dry-run (not executed): npm run backfill:convert-document-copies -- --project ${PROJECT}"
      fi
      ;;
    convert-copies-apply)
      require_restricted_label_project
      production_flag=""
      if [ "$ALLOW_PRODUCTION" = "1" ]; then
        production_flag=" --allow-production"
      fi
      marker_flag=""
      if [ -n "$CONVERT_MARKER" ]; then
        marker_flag=" --marker ${CONVERT_MARKER}"
      fi
      if [ "$CONFIRM" != "$PROJECT" ]; then
        if [ "$name" = "$STEP" ]; then
          echo "convert backfill apply needs the operator confirmation" >&2
          exit 1
        fi
      fi
      echo "convert backfill apply (not executed): npm run backfill:convert-document-copies -- --project ${PROJECT} --apply --confirm ${PROJECT}${production_flag}${marker_flag}"
      ;;
    convert-copies-verify)
      require_restricted_label_project
      if [ -z "$CONVERT_MARKER" ]; then
        echo "convert backfill marker refused: missing" >&2
        exit 1
      fi
      "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-convert-copy-marker.ts" --project "$PROJECT" --marker "$CONVERT_MARKER" --static
      ;;
    firestore-rules)
      require_restricted_label_project
      if [ -n "${FIRESTORE_EMULATOR_HOST:-}" ] || [ -n "${FIREBASE_AUTH_EMULATOR_HOST:-}" ] || [ -n "${FIREBASE_STORAGE_EMULATOR_HOST:-}" ]; then
        echo "restricted-row label marker refused: emulator" >&2
        exit 1
      fi
      if [ -z "$MARKER" ]; then
        echo "restricted-row label marker refused: missing" >&2
        exit 1
      fi
      if [ -z "$CONVERT_MARKER" ]; then
        echo "convert backfill marker refused: missing" >&2
        exit 1
      fi
      "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-restricted-label-marker.ts" --project "$PROJECT" --marker "$MARKER"
      "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-convert-copy-marker.ts" --project "$PROJECT" --marker "$CONVERT_MARKER"
      echo "restricted-row label re-dry-run is 0"
      echo "convert backfill re-dry-run is 0"
      echo "firestore rules deploy command (not executed): npx firebase-tools@15.36.0 deploy --only firestore:rules --project ${PROJECT}"
      ;;
    functions)
      python3 - "$ROOT" "$PROJECT" <<'PY'
import sys
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
if not (root / "firebase.json").is_file():
    print("firebase.json missing", file=sys.stderr)
    sys.exit(1)
if not (root / "functions/src").is_dir():
    print("functions source missing", file=sys.stderr)
    sys.exit(1)
print(f"functions deploy command (not executed): npx firebase-tools@15.36.0 deploy --only functions --project {project}")
print("functions deploy is before the load balancer")
PY
      ;;
    load-balancer)
      bash "$ROOT/scripts/gclb-asia-south1.sh" --dry-run --project "$PROJECT" --domain "${SIKANDER_GCLB_DOMAIN:-lb.example.test}"
      ;;
    vercel-build)
      public="${NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL-}"
      server="${SIKANDER_FUNCTIONS_API_BASE_URL-}"
      if [ "$public" != "$server" ] || [ -z "$public" ]; then
        echo "Functions API base URL is not an https load balancer URL" >&2
        exit 1
      fi
      SIKANDER_DEPLOY_PROFILE="$PROFILE" \
        NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL="$public" \
        SIKANDER_FUNCTIONS_API_BASE_URL="$server" \
        "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-functions-base-url-build.ts" --enforce
      echo "vercel-build precondition passed"
      ;;
    *)
      echo "unknown step $name" >&2
      exit 2
      ;;
  esac
  record_step "$name"
}

known=0
priors=()
for name in terraform-stage-1 pg-roles env preflight firestore restricted-labels-dry-run restricted-labels-apply restricted-labels-verify convert-copies-dry-run convert-copies-apply convert-copies-verify firestore-rules functions load-balancer vercel-build; do
  if [ "$name" = "$STEP" ]; then
    known=1
    break
  fi
  priors+=("$name")
done
if [ "$known" -ne 1 ]; then
  echo "unknown step $STEP" >&2
  exit 2
fi
for prev in "${priors[@]}"; do
  run_named "$prev"
done
run_named "$STEP"
