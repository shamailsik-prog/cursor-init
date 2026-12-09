variable "project_id" { type = string }

# Production certificate host is api.nhslegal.com. See production.tfvars.example.
# That example is not auto-loaded. Staging passes a different domain. There is
# no default, so a plan cannot silently use the production host.
variable "domain" {
  type        = string
  description = "Managed-certificate host. Production: api.nhslegal.com. Staging passes its own host."
}
variable "region" {
  type    = string
  default = "asia-south1"
}
variable "api_service" {
  type    = string
  default = "api"
}
