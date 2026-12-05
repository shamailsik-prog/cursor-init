#!/usr/bin/env python3
"""F32: static and bundle deploy-contract gate."""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

PRIMITIVE_ROLES = {"roles/owner", "roles/editor", "roles/viewer"}
EXPORT_RE = re.compile(r"^\s*export\s+\{([^}]+)\}\s+from", re.M)
ERROR_EVENT_RE = re.compile(r'(?:logRegisteredError|\.error)\(\s*["\']([a-z][a-z0-9_.]+)["\']')
MAX_DURATION_RE = re.compile(r"export\s+const\s+maxDuration\s*=\s*(\d+)")
BARE_SA_RE = re.compile(r"^[A-Za-z][A-Za-z0-9-]*@$")
BARE_SA_ASSIGN_RE = re.compile(
    r"""serviceAccount\s*:\s*(?:RUNTIME_SERVICE_ACCOUNT\b|["'][A-Za-z][A-Za-z0-9-]*@["'])"""
)


@dataclass(frozen=True)
class Finding:
    check: str
    message: str


def load_manifest(root: Path) -> dict:
    path = root / "infra/deploy-manifest.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("manifestVersion") != 1:
        raise SystemExit("FAIL [manifest] manifestVersion must be 1")
    return data


def _fail(check: str, message: str) -> Finding:
    return Finding(check, message)


def parse_index_exports(root: Path) -> set[str]:
    text = (root / "functions/src/index.ts").read_text(encoding="utf-8")
    names: set[str] = set()
    for block in EXPORT_RE.findall(text):
        for part in block.split(","):
            part = part.strip()
            if not part:
                continue
            if " as " in part:
                part = part.split(" as ")[-1].strip()
            names.add(part)
    return names


def run_static(root: Path, manifest: dict) -> list[Finding]:
    findings: list[Finding] = []
    findings.extend(_check_manifest_shape(manifest))
    findings.extend(_check_exports(root, manifest))
    findings.extend(_check_functions(manifest))
    findings.extend(_check_queues(manifest))
    findings.extend(_check_firebase_json(root, manifest))
    findings.extend(_check_ttl(root, manifest))
    findings.extend(_check_ttl_writers(root, manifest))
    findings.extend(_check_alerts(root, manifest))
    findings.extend(_check_alert_lines(root, manifest))
    findings.extend(_check_environments(manifest))
    findings.extend(_check_next(root, manifest))
    findings.extend(_check_next_corpus_research(root, manifest))
    findings.extend(_check_iam(manifest))
    findings.extend(_check_runtime_service_account_source(root))
    findings.extend(_check_runbook(root, manifest))
    findings.extend(_check_terraform(root, manifest))
    return findings


def _check_manifest_shape(manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    if manifest.get("project", {}).get("region") != "asia-south1":
        out.append(_fail("manifest", "project.region must be asia-south1"))
    if manifest.get("project", {}).get("database", {}).get("location") != "asia-south1":
        out.append(_fail("manifest", "database.location must be asia-south1"))
    return out


def _check_exports(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    manifest_names = {f["name"] for f in manifest.get("functions", [])}
    export_names = parse_index_exports(root)
    for name in sorted(manifest_names - export_names):
        out.append(_fail("exports", f"manifest function {name} is not exported from functions/src/index.ts"))
    for name in sorted(export_names - manifest_names):
        out.append(_fail("exports", f"export {name} is missing from the manifest"))
    return out


def _check_functions(manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    for fn in manifest.get("functions", []):
        for key in ("name", "region", "memory", "timeoutSeconds", "maxInstances", "serviceAccount", "ingress"):
            if key not in fn:
                out.append(_fail("functions", f"{fn.get('name', '?')} missing {key}"))
    return out


def _check_queues(manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    workers = [f for f in manifest.get("functions", []) if f.get("kind") == "taskQueue"]
    queues = manifest.get("queues", [])
    if len(workers) != len(queues):
        out.append(_fail("queues", "queue count must match taskQueue functions"))
    worker_names = {w["name"] for w in workers}
    for q in queues:
        if q.get("function") not in worker_names:
            out.append(_fail("queues", f"queue references unknown function {q.get('function')}"))
    return out


def _check_firebase_json(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    fb = json.loads((root / "firebase.json").read_text(encoding="utf-8"))
    if fb.get("firestore", {}).get("location") != manifest["project"]["database"]["location"]:
        out.append(_fail("firebase-json", "firestore.location mismatch"))
    if fb.get("functions", {}).get("runtime") != manifest["runtime"]["nodejs"]:
        out.append(_fail("firebase-json", "functions.runtime mismatch"))
    indexes_file = manifest.get("firebase", {}).get("indexesFile", "firestore.indexes.json")
    if fb.get("firestore", {}).get("indexes") != indexes_file:
        out.append(_fail("firebase-json", f"firestore.indexes must be {indexes_file}"))
    return out


def _check_ttl(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    indexes = json.loads((root / "firestore.indexes.json").read_text(encoding="utf-8"))
    overrides = indexes.get("fieldOverrides", [])
    for ttl in manifest.get("firestore", {}).get("ttl", []):
        match = next(
            (o for o in overrides if o.get("collectionGroup") == ttl["collectionGroup"] and o.get("fieldPath") == ttl["fieldPath"]),
            None,
        )
        if not match or not match.get("ttl"):
            out.append(_fail("ttl", f"missing ttl override for {ttl['collectionGroup']}.{ttl['fieldPath']}"))
    return out


def _check_ttl_writers(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    declared = {w for t in manifest.get("firestore", {}).get("ttl", []) for w in t.get("writers", [])}
    for writer in declared:
        if not (root / writer).is_file():
            out.append(_fail("ttl-writers", f"TTL writer missing: {writer}"))
    return out


PRINT_ENV_DERIVE_RE = re.compile(r"print-e(?:nv)?", re.I)


def profile_gcp_project_id(manifest: dict, profile: str) -> str | None:
    return manifest.get("environments", {}).get(profile, {}).get("gcpProjectId")


def bare_service_account_assignments(text: str) -> list[str]:
    return BARE_SA_ASSIGN_RE.findall(text)


def _check_runtime_service_account_source(root: Path) -> list[Finding]:
    out: list[Finding] = []
    base = root / "functions/src"
    if not base.is_dir():
        return [_fail("service-account", "functions/src missing")]
    for path in sorted(base.rglob("*.ts")):
        if bare_service_account_assignments(path.read_text(encoding="utf-8")):
            rel = path.relative_to(root).as_posix()
            out.append(
                _fail(
                    "service-account",
                    f"{rel} passes a bare service-account shorthand; Cloud Scheduler requires the full email",
                )
            )
    return out


def runtime_service_account_email(manifest: dict, profile: str) -> str:
    pid = profile_gcp_project_id(manifest, profile)
    if not pid:
        raise SystemExit(f"FAIL [manifest] environments.{profile}.gcpProjectId is required")
    local = manifest.get("identities", {}).get("runtime", {}).get("email", "sikander-functions@")
    return f"{local}{pid}.iam.gserviceaccount.com"


def resolve_deploy_env_file(root: Path, project_id: str) -> Path:
    return root / "functions" / f".env.{project_id}"


def _scan_expires_at_files(root: Path) -> set[str]:
    hits: set[str] = set()
    for base in (root / "functions/src", root / "platform/http"):
        if not base.is_dir():
            continue
        for path in base.rglob("*.ts"):
            if "expiresAt" in path.read_text(encoding="utf-8", errors="ignore"):
                hits.add(path.relative_to(root).as_posix())
    return hits


def _check_unclassified_expires_at(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    writers = {w for t in manifest.get("firestore", {}).get("ttl", []) for w in t.get("writers", [])}
    exempt = {e["path"] for e in manifest.get("firestore", {}).get("ttlExemptions", [])}
    for rel_str in _scan_expires_at_files(root):
        if rel_str not in writers and rel_str not in exempt:
            out.append(_fail("ttl", f"unclassified expiresAt writer {rel_str}"))
    return out


def _check_alerts(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    for policy in manifest.get("alerts", {}).get("policies", []):
        event = policy["event"]
        rb = root / policy["runbook"]
        if not rb.is_file():
            out.append(_fail("alerts", f"runbook missing for {event}"))
            continue
        if event not in rb.read_text(encoding="utf-8"):
            out.append(_fail("alerts", f"event {event} not mentioned in runbook"))
        for rel in policy.get("files", []):
            fp = root / rel
            if not fp.is_file() or event not in fp.read_text(encoding="utf-8"):
                out.append(_fail("alert-lines", f"event {event} not found in {rel}"))
    return out


def _check_alert_lines(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    registered = {p["event"] for p in manifest.get("alerts", {}).get("policies", [])}
    registered |= {e["event"] for e in manifest.get("alerts", {}).get("exemptions", [])}
    src = root / "functions/src"
    for path in src.rglob("*.ts"):
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            stripped = line.lstrip()
            if stripped.startswith("//") or stripped.startswith("*"):
                continue
            for event in ERROR_EVENT_RE.findall(line):
                if event not in registered:
                    out.append(_fail("alert-lines", f"unregistered ERROR event {event} in {path.relative_to(root)}"))
    return out


def _contract_env_without_profile(env: dict) -> dict:
    return {k: v for k, v in env.items() if k != "SIKANDER_DEPLOY_PROFILE"}


def _check_environments(manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    envs = manifest.get("environments", {})
    prod = envs.get("production", {}).get("env", {})
    stg = envs.get("staging", {}).get("env", {})
    if prod.get("SIKANDER_INGRESS_SETTINGS") == "ALLOW_ALL":
        out.append(_fail("environments", "production profile must not use ALLOW_ALL"))
    if _contract_env_without_profile(prod) != _contract_env_without_profile(stg):
        out.append(_fail("environments", "staging and production contract env must match"))
    for name, cfg in envs.items():
        if name == "local":
            continue
        if not cfg.get("gcpProjectId"):
            out.append(_fail("environments", f"profile {name} must declare gcpProjectId"))
        profile_env = cfg.get("env", {}).get("SIKANDER_DEPLOY_PROFILE")
        if profile_env != name:
            out.append(_fail("environments", f"profile {name} must set SIKANDER_DEPLOY_PROFILE={name}"))
    prod_id = envs.get("production", {}).get("gcpProjectId")
    stg_id = envs.get("staging", {}).get("gcpProjectId")
    if prod_id and stg_id and prod_id == stg_id:
        out.append(_fail("environments", "staging and production gcpProjectId must differ"))
    return out


def _check_next(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    for route in manifest.get("next", {}).get("routes", []):
        fp = root / route["file"]
        if not fp.is_file():
            out.append(_fail("next", f"missing route file {route['file']}"))
            continue
        m = MAX_DURATION_RE.search(fp.read_text(encoding="utf-8"))
        if not m or int(m.group(1)) != route["maxDuration"]:
            out.append(_fail("next", f"maxDuration mismatch in {route['file']}"))
    listed = {r["file"] for r in manifest.get("next", {}).get("routes", [])}
    for path in (root / "app").rglob("route.ts"):
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8")
        if MAX_DURATION_RE.search(text) and rel not in listed:
            out.append(_fail("next", f"route exports maxDuration but is not listed: {rel}"))
    return out


ENV_NAME_RE = re.compile(r"^SIKANDER_[A-Z0-9_]{1,64}$")
ROLE_NAME_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
CORPUS_RESEARCH_FILES = ("migration", "provisioning", "selection", "reader")


def _check_next_corpus_research(root: Path, manifest: dict) -> list[Finding]:
    """FA-D5-003: the Next runtime's research corpus reader. The manifest names the source, the role and the env vars
    (names only: the DSN and CA are Vercel secrets, never in the tree or in functions/.env), and the code, the migration
    and the provisioning use exactly those names."""
    out: list[Finding] = []
    block = manifest.get("next", {}).get("corpusResearch")
    if not isinstance(block, dict):
        return [_fail("next-corpus", "next.corpusResearch is missing (FA-D5-003: the research reader's source, role and secrets)")]
    if block.get("source") != "postgres":
        out.append(_fail("next-corpus", "next.corpusResearch.source must be postgres: production never reads the in-memory store"))
    role = block.get("role")
    if not isinstance(role, str) or not ROLE_NAME_RE.match(role):
        out.append(_fail("next-corpus", "next.corpusResearch.role must be a Postgres role name"))
        role = None
    secrets = block.get("secrets") if isinstance(block.get("secrets"), dict) else {}
    env = block.get("env") if isinstance(block.get("env"), dict) else {}
    names: dict[str, object] = {"selectorEnv": block.get("selectorEnv"), **{f"secrets.{k}": v for k, v in secrets.items()},
                                **{f"env.{k}": v for k, v in env.items()}}
    for required in ("selectorEnv", "secrets.url", "secrets.ca", "env.maxStalenessHours"):
        if required not in names:
            out.append(_fail("next-corpus", f"next.corpusResearch.{required} is missing"))
    for label, name in names.items():
        if not isinstance(name, str) or not ENV_NAME_RE.match(name):
            out.append(_fail("next-corpus", f"next.corpusResearch.{label} must be an env var name, not a value"))
    texts: dict[str, str] = {}
    for key in CORPUS_RESEARCH_FILES:
        rel = block.get(key)
        fp = root / rel if isinstance(rel, str) else None
        if fp is None or not fp.is_file():
            out.append(_fail("next-corpus", f"next.corpusResearch.{key} file is missing: {rel}"))
            continue
        texts[key] = fp.read_text(encoding="utf-8")
    selection = texts.get("selection", "")
    for label, name in names.items():
        if isinstance(name, str) and selection and f'"{name}"' not in selection:
            out.append(_fail("next-corpus", f"{block.get('selection')} does not read {name} ({label})"))
    if role:
        if "migration" in texts and f"CREATE ROLE {role} NOLOGIN" not in texts["migration"]:
            out.append(_fail("next-corpus", f"{block.get('migration')} does not create {role} NOLOGIN"))
        for key in ("provisioning", "reader", "selection"):
            if key in texts and role not in texts[key]:
                out.append(_fail("next-corpus", f"{block.get(key)} does not name {role}"))
    # A secret never travels in the Functions deploy env files the manifest describes.
    for profile, cfg in manifest.get("environments", {}).items():
        for name in secrets.values():
            if isinstance(name, str) and name in (cfg.get("env") or {}):
                out.append(_fail("next-corpus", f"environments.{profile}.env carries the secret {name}"))
    return out


def _check_iam(manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    for role in manifest.get("identities", {}).get("runtime", {}).get("projectRoles", []):
        role_id = role.get("role") if isinstance(role, dict) else role
        if role_id in PRIMITIVE_ROLES:
            out.append(_fail("iam", f"primitive role forbidden: {role_id}"))
    return out


def _check_runbook(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    rb_path = root / "docs/deploy/RELEASE_RUNBOOK.md"
    if not rb_path.is_file():
        return [_fail("runbook", "docs/deploy/RELEASE_RUNBOOK.md missing")]
    text = rb_path.read_text(encoding="utf-8").lower()
    steps = manifest.get("runbook", {}).get("orderedSteps", [])
    pos = -1
    for step in steps:
        key = step.lower()
        idx = text.find(key)
        if idx < 0 or idx < pos:
            out.append(_fail("runbook", f"runbook step out of order or missing: {step}"))
        pos = idx
    if "firebase deploy" in text and "deploy-preflight" in text:
        if text.find("firebase deploy") < text.find("deploy-preflight"):
            out.append(_fail("runbook", "firebase deploy must follow deploy-preflight"))
    if PRINT_ENV_DERIVE_RE.search(text):
        out.append(_fail("runbook", "must not generate functions/.env from manifest print-env"))
    for step in steps:
        if PRINT_ENV_DERIVE_RE.search(step):
            out.append(_fail("runbook", "manifest runbook must not derive functions/.env from print-env"))
    return out


def _check_terraform(root: Path, manifest: dict) -> list[Finding]:
    out: list[Finding] = []
    render = root / "infra/render_terraform.py"
    if not render.is_file():
        return [_fail("terraform", "infra/render_terraform.py missing")]
    proc = subprocess.run([sys.executable, str(render), "--check"], cwd=root, capture_output=True, text=True)
    if proc.returncode != 0:
        out.append(_fail("terraform", proc.stdout.strip() or proc.stderr.strip() or "terraform drift"))
    return out


def parse_dotenv(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        values[key] = val
    return values


def compare_endpoints(manifest: dict, endpoints: dict, profile: str, bundle_env: dict[str, str]) -> list[Finding]:
    out: list[Finding] = []
    by_name = {f["name"]: f for f in manifest.get("functions", [])}
    queue_by_fn = {q["function"]: q for q in manifest.get("queues", [])}
    for name, spec in by_name.items():
        ep = endpoints.get(name)
        if not ep:
            out.append(_fail("endpoints", f"missing endpoint {name} in bundle"))
            continue
        if ep.get("region") != [spec["region"]]:
            out.append(_fail("endpoints", f"{name} region mismatch"))
        if ep.get("maxInstances") != spec.get("maxInstances"):
            out.append(_fail("endpoints", f"{name} maxInstances mismatch"))
        if ep.get("timeoutSeconds") != spec.get("timeoutSeconds"):
            out.append(_fail("endpoints", f"{name} timeout mismatch"))
        if ep.get("availableMemoryMb") != 256:
            out.append(_fail("endpoints", f"{name} memory mismatch"))
        if ep.get("concurrency") != spec.get("concurrency"):
            out.append(_fail("endpoints", f"{name} concurrency mismatch"))
        if ep.get("minInstances") != spec.get("minInstances"):
            out.append(_fail("endpoints", f"{name} minInstances mismatch"))
        expected_sa = runtime_service_account_email(manifest, profile)
        got_sa = ep.get("serviceAccountEmail")
        if isinstance(got_sa, str) and BARE_SA_RE.fullmatch(got_sa):
            out.append(
                _fail(
                    "endpoints",
                    f"{name} service account is the bare shorthand; Cloud Scheduler requires {expected_sa}",
                )
            )
        elif got_sa != expected_sa:
            out.append(_fail("endpoints", f"{name} service account mismatch"))
        ingress = spec.get("ingress")
        if ingress == "env:SIKANDER_INGRESS_SETTINGS":
            expected_ingress = bundle_env.get("SIKANDER_INGRESS_SETTINGS")
            if not expected_ingress:
                out.append(_fail("endpoints", f"{name} bundle env missing SIKANDER_INGRESS_SETTINGS"))
            elif ep.get("ingressSettings") != expected_ingress:
                out.append(_fail("endpoints", f"{name} ingress mismatch"))
        elif ep.get("ingressSettings") != ingress:
            out.append(_fail("endpoints", f"{name} ingress mismatch"))
        trigger = spec.get("firestoreTrigger")
        if trigger:
            et = ep.get("eventTrigger") or {}
            patterns = et.get("eventFilterPathPatterns") or {}
            if patterns.get("document") != trigger.get("document"):
                out.append(_fail("endpoints", f"{name} firestore document path mismatch"))
            if et.get("retry") is not trigger.get("retry"):
                out.append(_fail("endpoints", f"{name} firestore trigger retry mismatch"))
        if spec.get("schedule"):
            st = ep.get("scheduleTrigger") or {}
            if st.get("schedule") != spec.get("schedule"):
                out.append(_fail("endpoints", f"{name} schedule mismatch"))
            if spec.get("timeZone") and st.get("timeZone") != spec.get("timeZone"):
                out.append(_fail("endpoints", f"{name} schedule timeZone mismatch"))
            want_retry = spec.get("retryConfig")
            if want_retry is not None:
                if (st.get("retryConfig") or {}) != want_retry:
                    out.append(_fail("endpoints", f"{name} schedule retryConfig mismatch"))
            elif st.get("retryConfig"):
                out.append(_fail("endpoints", f"{name} schedule must not set retryConfig"))
        if name in queue_by_fn:
            qspec = queue_by_fn[name]
            tqt = ep.get("taskQueueTrigger") or {}
            rl = tqt.get("rateLimits") or {}
            if rl.get("maxConcurrentDispatches") != qspec.get("maxConcurrentDispatches"):
                out.append(_fail("endpoints", f"{name} maxConcurrentDispatches mismatch"))
            if rl.get("maxDispatchesPerSecond") != qspec.get("maxDispatchesPerSecond"):
                out.append(_fail("endpoints", f"{name} maxDispatchesPerSecond mismatch"))
            want_retry = qspec.get("retryConfig")
            if not want_retry:
                out.append(_fail("endpoints", f"{name} manifest queue missing retryConfig"))
            else:
                got_retry = tqt.get("retryConfig") or {}
                for key in ("maxAttempts", "minBackoffSeconds", "maxBackoffSeconds", "maxDoublings", "maxRetrySeconds"):
                    if got_retry.get(key) != want_retry.get(key):
                        out.append(_fail("endpoints", f"{name} task queue retryConfig mismatch"))
                        break
        if name == "jobWorker":
            inv = (ep.get("taskQueueTrigger") or {}).get("invoker")
            if inv != spec.get("invoker"):
                out.append(_fail("endpoints", "jobWorker invoker mismatch"))
    for extra in set(endpoints) - set(by_name):
        out.append(_fail("endpoints", f"unexpected export in bundle: {extra}"))
    return out


def check_profile_project_id(manifest: dict, profile: str, project_id: str | None) -> list[Finding]:
    out: list[Finding] = []
    expected = profile_gcp_project_id(manifest, profile)
    if not expected:
        out.append(_fail("environments", f"profile {profile} missing gcpProjectId"))
        return out
    if not project_id:
        out.append(_fail("project-id", "--project-id is required"))
        return out
    if project_id != expected:
        out.append(_fail("project-id", f"--project-id must be {expected} for profile {profile}"))
    return out


def check_canonical_deploy_env_path(root: Path, manifest: dict, profile: str, env_file: str) -> list[Finding]:
    out: list[Finding] = []
    project_id = profile_gcp_project_id(manifest, profile)
    if not project_id:
        out.append(_fail("environments", f"profile {profile} missing gcpProjectId"))
        return out
    expected = resolve_deploy_env_file(root, project_id).resolve()
    given = Path(env_file).resolve()
    if given != expected:
        rel = expected.relative_to(root)
        out.append(_fail("env-file", f"env file must be {rel.as_posix()} (firebase deploy path for project {project_id})"))
    return out


# Per-project browser origins. Not in environments.env: staging and production
# must not be forced to the same value, and an unset deployed runtime fails closed.
OPTIONAL_CONSOLE_ORIGINS = "SIKANDER_CONSOLE_ALLOWED_ORIGINS"


def exact_console_origins(value: str) -> bool:
    parts = [part.strip() for part in value.split(",") if part.strip()]
    if not parts:
        return False
    for part in parts:
        if "*" in part or any(ch.isspace() for ch in part):
            return False
        parsed = urllib.parse.urlparse(part)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return False
        if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.params:
            return False
        if parsed.path not in ("",):
            return False
        if part != f"{parsed.scheme}://{parsed.netloc}":
            return False
    return True


def check_env_file(manifest: dict, profile: str, text: str) -> list[Finding]:
    out: list[Finding] = []
    expected = manifest.get("environments", {}).get(profile, {}).get("env", {})
    parsed = parse_dotenv(text)
    allowed = set(expected.keys())
    for key in parsed:
        if key in allowed:
            continue
        if key == OPTIONAL_CONSOLE_ORIGINS:
            if not exact_console_origins(parsed[key]):
                out.append(_fail("env-file", f"{key} must be a comma-separated list of exact origins"))
            continue
        out.append(_fail("env-file", f"unknown env key {key} for profile {profile}"))
    for key, value in expected.items():
        if parsed.get(key) != value:
            out.append(_fail("env-file", f"missing or wrong {key} for profile {profile}"))
    return out


def print_env(manifest: dict, profile: str) -> str:
    env = manifest.get("environments", {}).get(profile, {}).get("env", {})
    lines = [f"{k}={v}" for k, v in sorted(env.items())]
    return "\n".join(lines) + ("\n" if lines else "")


def load_endpoints_dump(root: Path, bundle_env: dict[str, str]) -> dict:
    script = root / "functions/scripts/dump-endpoints.cjs"
    env = os.environ.copy()
    env.update(bundle_env)
    raw = subprocess.check_output(["node", str(script)], cwd=root / "functions", text=True, env=env)
    return json.loads(raw)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--bundle", action="store_true")
    parser.add_argument("--profile", default="production")
    parser.add_argument("--project-id")
    parser.add_argument("--env-file")
    parser.add_argument("--print-env", nargs="?", const="production")
    parser.add_argument(
        "--validate-profile-project",
        action="store_true",
        help="Check --profile and --project-id against manifest only (no shell interpolation).",
    )
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parents[1]
    manifest = load_manifest(root)
    if args.validate_profile_project:
        findings = check_profile_project_id(manifest, args.profile, args.project_id)
        if findings:
            for f in findings:
                print(f"FAIL [{f.check}] {f.message}")
            return 1
        return 0
    if args.print_env is not None:
        profile = args.print_env if isinstance(args.print_env, str) else "production"
        sys.stdout.write(print_env(manifest, profile))
        return 0
    findings = run_static(root, manifest)
    findings.extend(_check_unclassified_expires_at(root, manifest))
    if args.bundle:
        if not args.env_file:
            print("FAIL [env-file] --bundle requires --env-file (functions/.env.<projectId>)")
            return 1
        env_text = Path(args.env_file).read_text(encoding="utf-8")
        bundle_env = parse_dotenv(env_text)
        findings.extend(check_profile_project_id(manifest, args.profile, args.project_id))
        findings.extend(check_canonical_deploy_env_path(root, manifest, args.profile, args.env_file))
        findings.extend(check_env_file(manifest, args.profile, env_text))
        findings.extend(compare_endpoints(manifest, load_endpoints_dump(root, bundle_env), args.profile, bundle_env))
    if findings:
        for f in findings:
            print(f"FAIL [{f.check}] {f.message}")
        return 1
    print("PASS: deploy contract")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
