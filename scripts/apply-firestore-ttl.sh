#!/usr/bin/env bash
# Compare the 9 Firestore TTL policies to the deploy manifest and
# firestore.indexes.json, then ask gcloud whether every composite index is
# READY and every TTL field is ACTIVE. --dry-run prints gcloud commands and
# does not run them. --apply is refused wherever it appears, including
# beside --check or --dry-run. The deploy hold stays in force.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for arg in "$@"; do
  if [ "$arg" = "--apply" ]; then
    echo "deploy hold is in force; refusing live apply" >&2
    exit 3
  fi
done
MODE="check"
PROJECT="${GCLOUD_PROJECT:-sikander-legal-os-stg}"
POLICIES=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check"; shift ;;
    --dry-run) MODE="dry-run"; shift ;;
    --project) PROJECT="$2"; shift 2 ;;
    --policies) POLICIES="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

python3 - "$ROOT" "$MODE" "$PROJECT" "$POLICIES" <<'PY'
import json
import shlex
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1])
mode = sys.argv[2]
project = sys.argv[3]
policies_arg = sys.argv[4]

def fail(message: str) -> None:
    print(message, file=sys.stderr)
    sys.exit(1)

def load_json(path: Path, label: str):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        fail(f"{label} is not json")
    except OSError:
        fail(f"{label} is missing")

def require_text(mapping, key: str, where: str) -> str:
    if not isinstance(mapping, dict) or key not in mapping:
        fail(f"TTL policy is missing {key} in {where}")
    value = mapping.get(key)
    if not isinstance(value, str) or value.strip() == "":
        fail(f"TTL policy is missing {key} in {where}")
    return value.strip()

policies_path = Path(policies_arg) if policies_arg else root / "infra/firestore-ttl-policies.json"
policies = load_json(policies_path, "TTL policy file")
manifest = load_json(root / "infra/deploy-manifest.json", "deploy manifest")
indexes = load_json(root / "firestore.indexes.json", "firestore.indexes.json")

raw_policies = policies.get("policies") if isinstance(policies, dict) else None
if not isinstance(raw_policies, list):
    fail("TTL policy is missing policies")
declared = []
for index, item in enumerate(raw_policies):
    where = f"policies[{index}]"
    declared.append((require_text(item, "collectionGroup", where), require_text(item, "field", where)))
if len(declared) != 9 or len(set(declared)) != 9:
    fail("TTL policy count is not 9")
if not isinstance(policies, dict) or policies.get("location") != "asia-south1":
    fail("TTL policy location is not asia-south1")
if policies.get("compositeIndexesReady") != 60:
    fail("TTL manifest composite index count is not 60")

firestore = manifest.get("firestore") if isinstance(manifest, dict) else None
ttl_rows = firestore.get("ttl") if isinstance(firestore, dict) else None
if not isinstance(ttl_rows, list):
    fail("TTL policy is missing firestore.ttl in the deploy manifest")
from_manifest = []
for index, item in enumerate(ttl_rows):
    where = f"deploy-manifest firestore.ttl[{index}]"
    from_manifest.append((require_text(item, "collectionGroup", where), require_text(item, "fieldPath", where)))
if sorted(declared) != sorted(from_manifest):
    fail("TTL manifest does not match deploy-manifest firestore.ttl")

overrides = []
raw_overrides = indexes.get("fieldOverrides") if isinstance(indexes, dict) else None
if not isinstance(raw_overrides, list):
    fail("TTL policy is missing fieldOverrides")
for index, item in enumerate(raw_overrides):
    if not isinstance(item, dict) or item.get("ttl") is not True:
        continue
    where = f"fieldOverrides[{index}]"
    overrides.append((require_text(item, "collectionGroup", where), require_text(item, "fieldPath", where)))
if set(declared) != set(overrides):
    fail("TTL manifest does not match firestore.indexes.json ttl overrides")
raw_indexes = indexes.get("indexes") if isinstance(indexes, dict) else None
if not isinstance(raw_indexes, list) or len(raw_indexes) != 60:
    fail("composite index count is not 60")

required = {
    "second_actor_approvals",
    "second_actor_approval_rates",
    "rate_limits",
}
groups = {group for group, _field in declared}
if not required <= groups:
    fail("ticket and rate TTL policies are missing")
if any(field != "expiresAt" for _group, field in declared):
    fail("TTL field is not expiresAt")

print(f"ttl policies {len(declared)} location asia-south1")
for group, field in declared:
    print(f"{group}.{field}")

database = "(default)"
if isinstance(policies, dict) and isinstance(policies.get("database"), str) and policies.get("database", "").strip():
    database = policies["database"].strip()

def run_gcloud(args: list[str]) -> str:
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=30)
    except FileNotFoundError:
        fail("gcloud is required to read index and TTL state")
    except subprocess.TimeoutExpired:
        fail("gcloud timed out reading index and TTL state")
    if proc.returncode != 0:
        fail("gcloud failed reading index and TTL state")
    return proc.stdout or ""

def load_records(raw: str, label: str) -> list:
    text = raw.strip()
    if text == "":
        fail(f"{label} returned no records")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        fail(f"{label} did not return json")
    if not isinstance(data, list):
        fail(f"{label} did not return a list")
    return data

def record_state(record, label: str) -> str:
    if not isinstance(record, dict) or "state" not in record:
        fail(f"{label} is missing state")
    state = record.get("state")
    if not isinstance(state, str) or state.strip() == "":
        fail(f"{label} is missing state")
    return state.strip()

# Firestore Admin v1 Field JSON (`gcloud firestore fields ttls list` and
# `describe --format=json`) puts readiness on ttlConfig.state. The Field
# resource has no top-level state; Index.state is a different resource and is
# not a TTL fallback. STATE_UNSPECIFIED and any other value fail closed.
# CREATING and NEEDS_REPAIR are known and are not ready.
TTL_STATES = {"CREATING", "ACTIVE", "NEEDS_REPAIR"}

def ttl_record_state(record) -> str:
    if not isinstance(record, dict):
        fail("TTL record is missing state")
    config = record.get("ttlConfig")
    if not isinstance(config, dict) or "state" not in config:
        fail("TTL record is missing state")
    state = config.get("state")
    if not isinstance(state, str) or state.strip() == "":
        fail("TTL record is missing state")
    state = state.strip()
    if state not in TTL_STATES:
        fail("TTL record state is unknown")
    return state

def collection_group(record) -> str:
    if isinstance(record, dict) and isinstance(record.get("collectionGroup"), str) and record["collectionGroup"].strip():
        return record["collectionGroup"].strip()
    name = record.get("name") if isinstance(record, dict) else None
    if not isinstance(name, str) or "collectionGroups/" not in name:
        fail("TTL record is missing collectionGroup")
    return name.split("collectionGroups/", 1)[1].split("/", 1)[0]

def ttl_field(record) -> str:
    if isinstance(record, dict) and isinstance(record.get("field"), str) and record["field"].strip():
        return record["field"].strip()
    name = record.get("name") if isinstance(record, dict) else None
    if not isinstance(name, str) or "/fields/" not in name:
        fail("TTL record is missing field")
    return name.split("/fields/", 1)[1].split("/", 1)[0]

if mode == "check":
    index_raw = run_gcloud([
        "gcloud", "firestore", "indexes", "composite", "list",
        f"--project={project}", f"--database={database}", "--format=json",
    ])
    index_rows = load_records(index_raw, "composite index list")
    if len(index_rows) < 60:
        fail("composite indexes are not all READY")
    for record in index_rows:
        if record_state(record, "index record") != "READY":
            fail("composite index is not READY")
    ttl_raw = run_gcloud([
        "gcloud", "firestore", "fields", "ttls", "list",
        f"--project={project}", f"--database={database}", "--format=json",
    ])
    ttl_rows_live = load_records(ttl_raw, "TTL list")
    seen = set()
    for record in ttl_rows_live:
        if ttl_record_state(record) != "ACTIVE":
            fail("TTL field is not ACTIVE")
        seen.add((collection_group(record), ttl_field(record)))
    if not set(declared) <= seen:
        fail("TTL field is not ACTIVE")
    print("composite indexes READY")
    print("ttl policies ACTIVE")

if mode == "dry-run":
    quoted_db = shlex.quote(database)
    quoted_project = shlex.quote(project)
    print("dry-run: firestore field TTL updates are not applied")
    print(
        "gcloud firestore indexes composite list "
        f"--project={quoted_project} --database={quoted_db} --format=json"
    )
    print(
        "gcloud firestore fields ttls list "
        f"--project={quoted_project} --database={quoted_db} --format=json"
    )
    for group, field in declared:
        print(
            "gcloud firestore fields ttls update "
            f"{shlex.quote(field)} --collection-group={shlex.quote(group)} --enable-ttl "
            f"--project={quoted_project} --database={quoted_db}"
        )
PY
