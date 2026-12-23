# Every placement and account value comes from the release pipeline's
# variables (terraform.tfvars holds placeholders). No region has a default.

variable "region" {
  description = "THYRON region code of this environment's data plane."
  type        = string
}

variable "backup_region" {
  type = string
}

variable "contabo_region" {
  type = string
}

variable "object_storage_id" {
  type = string
}

variable "backup_object_storage_id" {
  type = string
}

variable "s3_signing_region" {
  type = string
}

variable "evidence_store" {
  type = object({
    bucket           = string
    region           = string
    endpoint         = string
    force_path_style = bool
    kms_key_id       = optional(string)
    location         = string
  })
}

variable "image_id" {
  type = string
}

variable "ssh_key_secret_ids" {
  type = list(number)
}

variable "admin_cidrs" {
  type = list(string)
}

variable "k3s_version" {
  type = string
}

variable "k3s_sha256" {
  type = string
}

variable "k8s_server_product_id" {
  type = string
}

variable "k8s_agent_product_id" {
  type = string
}

variable "database_product_id" {
  type = string
}

variable "redis_product_id" {
  type = string
}

variable "database_host_name" {
  type = string
}
