# Stage 2 provider pin. This directory is applied only after the api
# Cloud Run / Functions service exists. CI does not run terraform apply.

terraform {
  required_version = ">= 1.6.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "6.50.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
