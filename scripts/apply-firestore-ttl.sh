#!/usr/bin/env bash
# Compare the 9 Firestore TTL policies to the deploy manifest and
# firestore.indexes.json. --dry-run prints gcloud commands and does not run
# them. --apply is refused while the deploy hold is in force.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="check"
PROJECT="${GCLOUD_PROJECT:-sikander-legal-os-stg}"
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check"; shift ;;
    --dry-run) MODE="dry-run"; shift ;;
    --apply) MODE="apply"; shift ;;
    --project) PROJECT="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ "$MODE" = "apply" ]; then
  echo "deploy hold is in force; refusing live apply" >&2
  exit 3
fi

python3 - "$ROOT" "$MODE" "$PROJECT" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
mode = sys.argv[2]
project = sys.argv[3]

policies = json.loads((root / "infra/firestore-ttl-policies.json").read_text(encoding="utf-8"))
manifest = json.loads((root / "infra/deploy-manifest.json").read_text(encoding="utf-8"))
indexes = json.loads((root / "firestore.indexes.json").read_text(encoding="utf-8"))

declared = [(p["collectionGroup"], p["field"]) for p in policies["policies"]]
if len(declared) != 9 or len(set(declared)) != 9:
    print("TTL policy count is not 9", file=sys.stderr)
    sys.exit(1)
if policies.get("location") != "asia-south1":
    print("TTL policy location is not asia-south1", file=sys.stderr)
    sys.exit(1)
if policies.get("compositeIndexesReady") != 60:
    print("TTL manifest composite index count is not 60", file=sys.stderr)
    sys.exit(1)

from_manifest = [(t["collectionGroup"], t["fieldPath"]) for t in manifest["firestore"]["ttl"]]
if sorted(declared) != sorted(from_manifest):
    print("TTL manifest does not match deploy-manifest firestore.ttl", file=sys.stderr)
    sys.exit(1)

overrides = {
    (o["collectionGroup"], o["fieldPath"])
    for o in indexes.get("fieldOverrides", [])
    if o.get("ttl") is True
}
if set(declared) != overrides:
    print("TTL manifest does not match firestore.indexes.json ttl overrides", file=sys.stderr)
    sys.exit(1)
if len(indexes.get("indexes", [])) != 60:
    print("composite index count is not 60", file=sys.stderr)
    sys.exit(1)

required = {
    "second_actor_approvals",
    "second_actor_approval_rates",
    "rate_limits",
}
groups = {group for group, _field in declared}
if not required <= groups:
    print("ticket and rate TTL policies are missing", file=sys.stderr)
    sys.exit(1)
if any(field != "expiresAt" for _group, field in declared):
    print("TTL field is not expiresAt", file=sys.stderr)
    sys.exit(1)

print(f"ttl policies {len(declared)} location asia-south1")
for group, field in declared:
    print(f"{group}.{field}")

if mode == "dry-run":
    database = policies.get("database", "(default)")
    print("dry-run: firestore field TTL updates are not applied")
    for group, field in declared:
        print(
            "gcloud firestore fields ttls update "
            f"{field} --collection-group={group} --enable-ttl "
            f"--project={project} --database={database}"
        )
PY
