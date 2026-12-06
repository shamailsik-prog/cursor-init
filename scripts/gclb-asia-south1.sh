#!/usr/bin/env bash
# Print the external HTTPS load balancer in front of the asia-south1
# Cloud Run service `api`. --dry-run is the default. --apply is refused
# while the deploy hold is in force. This script does not call gcloud or
# terraform.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="dry-run"
DOMAIN="${SIKANDER_GCLB_DOMAIN:-}"
PROJECT="${GCLOUD_PROJECT:-sikander-legal-os-stg}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --apply) MODE="apply"; shift ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ "$MODE" = "apply" ]; then
  echo "deploy hold is in force; refusing live apply" >&2
  exit 3
fi

python3 - "$ROOT" "$PROJECT" "$DOMAIN" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
project = sys.argv[2]
domain = sys.argv[3] or "<domain>"
spec = json.loads((root / "infra/gclb.json").read_text(encoding="utf-8"))
tf = (root / "infra/terraform/stage2/loadbalancer.tf").read_text(encoding="utf-8")
region = spec["region"]
service = spec["service"]
if region != "asia-south1":
    print("load balancer region is not asia-south1", file=sys.stderr)
    sys.exit(1)
if service != "api":
    print("load balancer service is not api", file=sys.stderr)
    sys.exit(1)
if spec.get("negType") != "serverless":
    print("load balancer NEG is not serverless", file=sys.stderr)
    sys.exit(1)
if "google_compute_region_network_endpoint_group" not in tf or "EXTERNAL_MANAGED" not in tf:
    print("stage2 load balancer terraform is missing", file=sys.stderr)
    sys.exit(1)
for key in ("address", "neg", "backend", "urlMap", "certificate", "proxy", "forwardingRule"):
    if spec["names"][key] not in tf:
        print(f"stage2 terraform is missing {spec['names'][key]}", file=sys.stderr)
        sys.exit(1)

names = spec["names"]
url = f"https://{domain}"
print("dry-run: external HTTPS load balancer")
print(f"region={region}")
print(f"service={service}")
print(f"network-endpoint-type={spec['negType']}")
print(f"scheme={spec['scheme']}")
print(f"url={url}")
print(f"terraform: infra/terraform/stage2 (not applied)")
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
