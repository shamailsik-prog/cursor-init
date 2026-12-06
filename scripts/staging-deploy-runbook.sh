#!/usr/bin/env bash
# Staging precondition order for S-02. Each step is a local check. A later
# step is refused until every earlier step has passed:
#   firestore -> ddl -> env -> load-balancer -> vercel-build
# Firestore rules and indexes (9 TTL policies, including ticket and rate
# expiresAt) come first. Then the platform DDL order. Then env vars. Then
# the asia-south1 load balancer. Then the Vercel build check, which requires
# the public Functions URL to be https.
# --apply is refused while the deploy hold is in force. This script does not
# call gcloud, firebase, psql, terraform apply, or next build.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STEP=""
STATE=""
APPLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --step) STEP="$2"; shift 2 ;;
    --state) STATE="$2"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --dry-run) APPLY=0; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$STEP" ] || [ -z "$STATE" ]; then
  echo "usage: staging-deploy-runbook.sh --step <name> --state <file>" >&2
  exit 2
fi

if [ "$APPLY" -eq 1 ]; then
  echo "deploy hold is in force; refusing live apply" >&2
  exit 3
fi

python3 - "$STATE" "$STEP" <<'PY'
import json
import sys
from pathlib import Path

state_path = Path(sys.argv[1])
step = sys.argv[2]
order = ["firestore", "ddl", "env", "load-balancer", "vercel-build"]
if step not in order:
    print(f"unknown step {step}", file=sys.stderr)
    sys.exit(2)
raw = state_path.read_text(encoding="utf-8") if state_path.exists() else ""
try:
    data = json.loads(raw) if raw.strip() else {}
except json.JSONDecodeError:
    print("state file is not json", file=sys.stderr)
    sys.exit(2)
if not isinstance(data, dict):
    print("state file is not an object", file=sys.stderr)
    sys.exit(2)
for prev in order[: order.index(step)]:
    entry = data.get(prev)
    if not isinstance(entry, dict) or entry.get("status") != "passed":
        print(f"refusing step {step}: prior step {prev} has not passed", file=sys.stderr)
        sys.exit(1)
PY

record_step() {
  python3 - "$STATE" "$STEP" <<'PY'
import json
import sys
from pathlib import Path

state_path = Path(sys.argv[1])
step = sys.argv[2]
raw = state_path.read_text(encoding="utf-8") if state_path.exists() else ""
data = json.loads(raw) if raw.strip() else {}
data[step] = {"status": "passed", "mode": "check"}
state_path.parent.mkdir(parents=True, exist_ok=True)
state_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
print(f"recorded step {step}")
PY
}

case "$STEP" in
  firestore)
    bash "$ROOT/scripts/apply-firestore-ttl.sh" --check
    record_step
    ;;
  ddl)
    python3 - "$ROOT" <<'PY'
import sys
from pathlib import Path

root = Path(sys.argv[1])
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
PY
    record_step
    ;;
  env)
    python3 - "$ROOT" <<'PY'
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
env_file = root / "functions/.env.sikander-legal-os-stg"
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

if values.get("SIKANDER_DEPLOY_PROFILE") != "staging":
    refuse("SIKANDER_DEPLOY_PROFILE")
if values.get("SIKANDER_INGRESS_SETTINGS") != "ALLOW_INTERNAL_AND_GCLB":
    refuse("SIKANDER_INGRESS_SETTINGS")
if values.get("TRUSTED_PROXY_HOPS") != "1":
    refuse("TRUSTED_PROXY_HOPS")
origin = values.get("SIKANDER_CONSOLE_ALLOWED_ORIGINS", "")
if not origin.startswith("https://") or "*" in origin or " " in origin:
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
    record_step
    ;;
  load-balancer)
    bash "$ROOT/scripts/gclb-asia-south1.sh" --dry-run
    record_step
    ;;
  vercel-build)
    public="${NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL-}"
    server="${SIKANDER_FUNCTIONS_API_BASE_URL-}"
    if [ "$public" != "$server" ] || [ -z "$public" ]; then
      echo "Functions API base URL is not an https load balancer URL" >&2
      exit 1
    fi
    SIKANDER_DEPLOY_PROFILE=staging \
      NEXT_PUBLIC_SIKANDER_FUNCTIONS_API_BASE_URL="$public" \
      "$ROOT/node_modules/.bin/tsx" "$ROOT/scripts/check-functions-base-url-build.ts" --enforce
    echo "vercel-build precondition passed"
    record_step
    ;;
  *)
    echo "unknown step $STEP" >&2
    exit 2
    ;;
esac
