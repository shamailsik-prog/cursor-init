# Stage 2 only. Apply from this directory after the asia-south1 Cloud Run
# service `api` exists. Stage 1 (`infra/terraform`) does not include these
# resources. This file is not applied by CI. A deploy hold refuses live apply
# from scripts/gclb-asia-south1.sh.

resource "google_compute_global_address" "api" {
  project = var.project_id
  name    = "sikander-api-lb-ip"
}

resource "google_compute_region_network_endpoint_group" "api" {
  project               = var.project_id
  name                  = "sikander-api-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = var.api_service
  }
}

resource "google_compute_backend_service" "api" {
  project               = var.project_id
  name                  = "sikander-api-backend"
  protocol              = "HTTPS"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  backend {
    group = google_compute_region_network_endpoint_group.api.id
  }
}

resource "google_compute_url_map" "api" {
  project         = var.project_id
  name            = "sikander-api-url-map"
  default_service = google_compute_backend_service.api.id
}

resource "google_compute_managed_ssl_certificate" "api" {
  project = var.project_id
  name    = "sikander-api-cert"
  managed {
    domains = [var.domain]
  }
}

resource "google_compute_target_https_proxy" "api" {
  project          = var.project_id
  name             = "sikander-api-https-proxy"
  url_map          = google_compute_url_map.api.id
  ssl_certificates = [google_compute_managed_ssl_certificate.api.id]
}

resource "google_compute_global_forwarding_rule" "api" {
  project               = var.project_id
  name                  = "sikander-api-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.api.id
  port_range            = "443"
  target                = google_compute_target_https_proxy.api.id
}

output "functions_api_base_url" {
  value = "https://${var.domain}"
}
