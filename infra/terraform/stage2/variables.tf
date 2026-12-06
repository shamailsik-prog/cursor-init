variable "project_id" { type = string }
variable "domain" { type = string }
variable "region" {
  type    = string
  default = "asia-south1"
}
variable "api_service" {
  type    = string
  default = "api"
}
