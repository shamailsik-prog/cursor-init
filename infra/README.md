# Infrastructure projection (F32)

`deploy-manifest.json` is the source of truth for the production deployment contract. `render_terraform.py` generates `terraform/*.tf` for GCP resources that `firebase deploy` does not manage (IAM, Firestore database location, alert policies). Regenerate after manifest edits:

```bash
python3 infra/render_terraform.py --write
python3 infra/render_terraform.py --check
```

CI compares committed Terraform to the renderer output (`ci_gates/check_deploy_contract.py`).

`terraform/stage2` is not produced by the renderer. It is the external HTTPS load balancer for the asia-south1 `api` service and is applied only after that service exists. `scripts/gclb-asia-south1.sh --dry-run` prints the same resources and does not call a cloud API.

Production stage 2 sets the certificate domain to `api.nhslegal.com` (`infra/terraform/stage2/production.tfvars.example`, or `-var domain=api.nhslegal.com`). Terraform does not load that example. Staging passes its own domain at plan time and does not use the file. The production Functions base URL on Vercel is `https://api.nhslegal.com`. DNS records for `api` and `legalos` are in `docs/deploy/RELEASE_RUNBOOK.md`. A later staging hostname, if one is chosen, is proposed there as `api-stg.nhslegal.com` and `legalos-stg.nhslegal.com`. Those names are documentation only.
