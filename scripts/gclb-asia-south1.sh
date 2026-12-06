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
import json
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
domain = sys.argv[3] or "lb.example.test"
spec = json.loads((root / "infra/gclb.json").read_text(encoding="utf-8"))
tf = (root / "infra/terraform/stage2/loadbalancer.tf").read_text(encoding="utf-8")
versions = (root / "infra/terraform/stage2/versions.tf").read_text(encoding="utf-8")
region = spec["region"]
service = spec["service"]

def fail(message: str) -> None:
    print(message, file=sys.stderr)
    sys.exit(1)

if region != "asia-south1":
    fail("load balancer region is not asia-south1")
if service != "api":
    fail("load balancer service is not api")
if spec.get("negType") != "serverless":
    fail("load balancer NEG is not serverless")
if spec.get("scheme") != "EXTERNAL_MANAGED":
    fail("load balancer scheme is not EXTERNAL_MANAGED")
if "google_compute_region_network_endpoint_group" not in tf or "EXTERNAL_MANAGED" not in tf:
    fail("stage2 load balancer terraform is missing")
if "log_config" not in tf or "sample_rate" not in tf:
    fail("stage2 load balancer terraform has no request logging")
if "google_compute_security_policy" not in tf or "sikander-api-armor" not in tf:
    fail("stage2 load balancer terraform has no Cloud Armor policy")
if 'security_policy' not in tf:
    fail("stage2 backend has no Cloud Armor policy attached")
if "hashicorp/google" not in versions or 'version = "6.50.0"' not in versions:
    fail("stage2 google provider is not pinned")
if "cloud_run" not in tf or "var.api_service" not in tf:
    fail("stage2 NEG does not target the api service")
if 'port_range' not in tf or '"443"' not in tf:
    fail("stage2 forwarding rule is not port 443")
for key in ("address", "neg", "backend", "urlMap", "certificate", "proxy", "forwardingRule"):
    if spec["names"][key] not in tf:
        fail(f"stage2 terraform is missing {spec['names'][key]}")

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
