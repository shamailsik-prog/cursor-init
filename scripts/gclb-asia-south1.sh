#!/usr/bin/env bash
# Print the external HTTPS load balancer in front of the asia-south1
# Cloud Run / Functions service `api`. The api function is described before
# any backend command is printed. --dry-run is the default. --apply is
# refused wherever it appears. This script does not run terraform apply.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for arg in "$@"; do
  if [ "$arg" = "--apply" ]; then
    echo "deploy hold is in force; refusing live apply" >&2
    exit 3
  fi
done
MODE="dry-run"
DOMAIN="${SIKANDER_GCLB_DOMAIN:-}"
PROJECT="${GCLOUD_PROJECT:-sikander-legal-os-stg}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ "$MODE" != "dry-run" ]; then
  echo "unknown mode" >&2
  exit 2
fi

python3 - "$ROOT" "$PROJECT" "$DOMAIN" <<'PY'
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
domain = sys.argv[3] or "lb.example.test"
spec = json.loads((root / "infra/gclb.json").read_text(encoding="utf-8"))
stage2 = root / "infra/terraform/stage2"
region = spec["region"]
service = spec["service"]

TF_VERSION = "1.9.8"
TF_SHA256 = "186e0145f5e5f2eb97cbd785bc78f21bae4ef15119349f6ad4fa535b83b10df8"

def fail(message: str) -> None:
    print(message, file=sys.stderr)
    sys.exit(1)

def terraform_bin() -> str:
    found = shutil.which("terraform")
    if found:
        return found
    cache = Path(os.environ.get("XDG_CACHE_HOME", str(Path.home() / ".cache"))) / "sikander-terraform" / TF_VERSION
    binary = cache / "terraform"
    if binary.is_file():
        return str(binary)
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / f"terraform_{TF_VERSION}_linux_amd64.zip"
    url = f"https://releases.hashicorp.com/terraform/{TF_VERSION}/terraform_{TF_VERSION}_linux_amd64.zip"
    try:
        urllib.request.urlretrieve(url, archive)
    except OSError:
        fail("terraform is required to plan the load balancer")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != TF_SHA256:
        fail("terraform archive checksum did not match")
    with zipfile.ZipFile(archive) as packed:
        packed.extract("terraform", cache)
    binary.chmod(binary.stat().st_mode | stat.S_IEXEC)
    return str(binary)

def constant(expr: object):
    if isinstance(expr, dict) and "constant_value" in expr:
        return expr["constant_value"]
    return None

def planned_resource(plan: dict, resource_type: str) -> dict:
    resources = plan.get("planned_values", {}).get("root_module", {}).get("resources", [])
    for item in resources:
        if isinstance(item, dict) and item.get("type") == resource_type:
            return item
    fail(f"stage2 plan is missing {resource_type}")
    return {}

def configured_resource(plan: dict, resource_type: str) -> dict:
    resources = plan.get("configuration", {}).get("root_module", {}).get("resources", [])
    for item in resources:
        if isinstance(item, dict) and item.get("type") == resource_type:
            return item
    fail(f"stage2 plan is missing {resource_type}")
    return {}

def run_terraform(binary: str, args: list[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run([binary, *args], capture_output=True, text=True, timeout=180, env=env)
    except subprocess.TimeoutExpired:
        fail("terraform plan timed out")
    return subprocess.CompletedProcess(args, 1, "", "")

def load_plan(binary: str) -> dict:
    plugin_cache = Path(os.environ.get("XDG_CACHE_HOME", str(Path.home() / ".cache"))) / "sikander-terraform" / "plugin-cache"
    plugin_cache.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="sikander-gclb-plan-"))
    key_path = work / "key.pem"
    cred_path = work / "cred.json"
    plan_path = work / "plan.tfplan"
    try:
        try:
            key = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, timeout=30)
        except (FileNotFoundError, subprocess.TimeoutExpired):
            fail("openssl is required to plan the load balancer without cloud credentials")
        if key.returncode != 0 or not key.stdout:
            fail("openssl is required to plan the load balancer without cloud credentials")
        key_path.write_bytes(key.stdout)
        cred_path.write_text(json.dumps({
            "type": "service_account",
            "project_id": project,
            "private_key_id": "plan-only",
            "private_key": key.stdout.decode("utf-8"),
            "client_email": "plan-only@local.iam.gserviceaccount.com",
            "client_id": "0",
            "token_uri": "https://oauth2.googleapis.com/token",
        }), encoding="utf-8")
        env = os.environ.copy()
        env["GOOGLE_CREDENTIALS"] = str(cred_path)
        env["TF_PLUGIN_CACHE_DIR"] = str(plugin_cache)
        env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
        env["TF_IN_AUTOMATION"] = "1"
        init = run_terraform(binary, [
            f"-chdir={stage2}", "init", "-backend=false", "-input=false", "-no-color",
        ], env)
        if init.returncode != 0:
            fail("terraform plan failed")
        planned = run_terraform(binary, [
            f"-chdir={stage2}", "plan", "-refresh=false", "-input=false", "-lock=false", "-no-color",
            f"-var=project_id={project}", f"-var=domain={domain}", f"-out={plan_path}",
        ], env)
        if planned.returncode != 0:
            fail("terraform plan failed")
        shown = run_terraform(binary, [f"-chdir={stage2}", "show", "-json", str(plan_path)], env)
        if shown.returncode != 0 or not (shown.stdout or "").strip():
            fail("terraform plan failed")
        try:
            data = json.loads(shown.stdout)
        except json.JSONDecodeError:
            fail("terraform plan JSON is not json")
        if not isinstance(data, dict):
            fail("terraform plan JSON is not an object")
        return data
    finally:
        shutil.rmtree(work, ignore_errors=True)

if region != "asia-south1":
    fail("load balancer region is not asia-south1")
if service != "api":
    fail("load balancer service is not api")
if spec.get("negType") != "serverless":
    fail("load balancer NEG is not serverless")
if spec.get("scheme") != "EXTERNAL_MANAGED":
    fail("load balancer scheme is not EXTERNAL_MANAGED")

plan = load_plan(terraform_bin())
provider = plan.get("configuration", {}).get("provider_config", {}).get("google", {})
if provider.get("full_name") != "registry.terraform.io/hashicorp/google" or provider.get("version_constraint") != "6.50.0":
    fail("stage2 google provider is not pinned")

backend_values = planned_resource(plan, "google_compute_backend_service").get("values", {})
log_config = backend_values.get("log_config")
log_row = log_config[0] if isinstance(log_config, list) and log_config else None
if not isinstance(log_row, dict) or log_row.get("enable") is not True or float(log_row.get("sample_rate") or 0) != 1.0:
    fail("stage2 load balancer plan has no request logging")
backend_expr = configured_resource(plan, "google_compute_backend_service").get("expressions", {})
security_refs = backend_expr.get("security_policy", {}).get("references", []) if isinstance(backend_expr.get("security_policy"), dict) else []
if not any("google_compute_security_policy" in ref for ref in security_refs):
    fail("stage2 backend has no Cloud Armor policy attached")

armor = planned_resource(plan, "google_compute_security_policy")
if armor.get("values", {}).get("name") != "sikander-api-armor":
    fail("stage2 load balancer plan has no Cloud Armor policy")
armor_rules = configured_resource(plan, "google_compute_security_policy").get("expressions", {}).get("rule", [])
xss = False
if isinstance(armor_rules, list):
    for rule in armor_rules:
        if not isinstance(rule, dict):
            continue
        matches = rule.get("match") if isinstance(rule.get("match"), list) else []
        for match in matches:
            exprs = match.get("expr") if isinstance(match, dict) and isinstance(match.get("expr"), list) else []
            for expr in exprs:
                value = constant(expr.get("expression")) if isinstance(expr, dict) else None
                if isinstance(value, str) and "evaluatePreconfiguredWaf" in value:
                    xss = True
if not xss:
    fail("stage2 load balancer plan has no Cloud Armor policy")

neg = planned_resource(plan, "google_compute_region_network_endpoint_group").get("values", {})
cloud_run = neg.get("cloud_run")
cloud_service = cloud_run[0].get("service") if isinstance(cloud_run, list) and cloud_run and isinstance(cloud_run[0], dict) else None
if neg.get("network_endpoint_type") != "SERVERLESS" or cloud_service != service or neg.get("region") != region:
    fail("stage2 NEG does not target the api service")

forward = planned_resource(plan, "google_compute_global_forwarding_rule").get("values", {})
if forward.get("port_range") != "443" or forward.get("load_balancing_scheme") != "EXTERNAL_MANAGED":
    fail("stage2 forwarding rule is not port 443")

planned_names = {
    "address": planned_resource(plan, "google_compute_global_address").get("values", {}).get("name"),
    "neg": neg.get("name"),
    "backend": backend_values.get("name"),
    "urlMap": planned_resource(plan, "google_compute_url_map").get("values", {}).get("name"),
    "certificate": planned_resource(plan, "google_compute_managed_ssl_certificate").get("values", {}).get("name"),
    "proxy": planned_resource(plan, "google_compute_target_https_proxy").get("values", {}).get("name"),
    "forwardingRule": forward.get("name"),
}
for key, expected in spec["names"].items():
    if planned_names.get(key) != expected:
        fail(f"stage2 plan is missing {expected}")

try:
    described = subprocess.run(
        [
            "gcloud", "functions", "describe", service,
            f"--region={region}", f"--project={project}", "--format=value(name)",
        ],
        capture_output=True, text=True, timeout=30,
    )
except FileNotFoundError:
    fail("gcloud is required to confirm the api function exists")
except subprocess.TimeoutExpired:
    fail("gcloud timed out describing the api function")
name = (described.stdout or "").strip()
if described.returncode != 0 or (name != service and not name.endswith("/" + service)):
    fail("api function is not present; refusing the load balancer backend")

names = spec["names"]
url = f"https://{domain}"
print("dry-run: external HTTPS load balancer")
print(f"region={region}")
print(f"service={service}")
print(f"network-endpoint-type={spec['negType']}")
print(f"scheme={spec['scheme']}")
print(f"url={url}")
print("logging=backend log_config")
print("cloud-armor=sikander-api-armor")
print("provider=hashicorp/google version=6.50.0")
print(f"dns: create an A record for {domain} at {names['address']} before the managed certificate serves")
print("terraform: infra/terraform/stage2 (not applied)")
print(
    "gcloud functions describe "
    f"{service} --region={region} --project={project}"
)
print(
    "gcloud compute addresses create "
    f"{names['address']} --global --project={project}"
)
print(
    "gcloud compute network-endpoint-groups create "
    f"{names['neg']} --region={region} --network-endpoint-type=serverless "
    f"--cloud-run-service={service} --project={project}"
)
print(
    "gcloud compute backend-services create "
    f"{names['backend']} --global --load-balancing-scheme=EXTERNAL_MANAGED "
    f"--protocol=HTTPS --project={project}"
)
print(
    "gcloud compute backend-services add-backend "
    f"{names['backend']} --global --network-endpoint-group={names['neg']} "
    f"--network-endpoint-group-region={region} --project={project}"
)
print(
    "gcloud compute url-maps create "
    f"{names['urlMap']} --default-service={names['backend']} --global --project={project}"
)
print(
    "gcloud compute ssl-certificates create "
    f"{names['certificate']} --domains={domain} --global --project={project}"
)
print(
    "gcloud compute target-https-proxies create "
    f"{names['proxy']} --url-map={names['urlMap']} --ssl-certificates={names['certificate']} "
    f"--global --project={project}"
)
print(
    "gcloud compute forwarding-rules create "
    f"{names['forwardingRule']} --global --load-balancing-scheme=EXTERNAL_MANAGED "
    f"--address={names['address']} --target-https-proxy={names['proxy']} "
    f"--ports=443 --project={project}"
)
PY
