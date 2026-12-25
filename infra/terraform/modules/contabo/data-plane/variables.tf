# One data plane on Contabo: a self-run Kubernetes cluster, PostgreSQL 16
# with a standby and backups, Redis, and the content buckets. THYRON manages
# the keys (Contabo has no key service), so it serves the shared cloud only;
# a customer that requires its own keys, or a country that does not allow
# Contabo, uses the sovereign installation (infra/k8s/overlays/on-premises).

variable "name" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,30}$", var.name))
    error_message = "name must be 3 to 31 lower-case letters, digits or hyphens, starting with a letter."
  }
}

variable "region" {
  description = "THYRON region code of the data plane (a data_storage_location)."
  type        = string
}

variable "contabo_region" {
  description = "Contabo's region for the servers. Required, no default."
  type        = string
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

variable "period_months" {
  type    = number
  default = 1
}

variable "k8s_server_product_id" {
  type = string
}

variable "k8s_agent_product_id" {
  type = string
}

variable "k8s_agent_count" {
  type    = number
  default = 3
}

variable "k3s_version" {
  type = string
}

variable "k3s_sha256" {
  type = string
}

variable "public_ingress" {
  type    = bool
  default = true
}

variable "database_product_id" {
  type = string
}

variable "database_volume_gb" {
  type = number
}

variable "database_host_name" {
  description = "DNS name of the database primary, as its TLS certificate names it."
  type        = string
}

variable "backup_retention_days" {
  type    = number
  default = 35
}

variable "redis_product_id" {
  type = string
}

variable "object_storage_id" {
  type = string
}

variable "backup_object_storage_id" {
  type    = string
  default = null
}

variable "backup_copy_target" {
  description = "The second copy at another provider instead of a second Contabo location (D-48): deployments/hetzner_backup_target's backup_copy_target output. Exactly one of this and backup_object_storage_id."
  type = object({
    provider       = string
    region         = string
    location       = string
    endpoint       = string
    signing_region = string
    buckets        = map(string)
  })
  default = null
}

variable "s3_signing_region" {
  type = string
}

variable "bucket_prefix" {
  type = string
}

variable "evidence_store" {
  description = <<-EOT
    The object-locked evidence store (ADR-0033). Created and checked with
    infra/tools/check_object_lock.py, which must report that it meets the
    evidence rules; on Contabo only if that check passes there, otherwise on
    another S3 store in an allowed data location. kms_key_id is required by
    core-api in production (EVIDENCE_S3_KMS_KEY_ID); Contabo has no key service.
  EOT
  type = object({
    bucket           = string
    region           = string
    endpoint         = string
    force_path_style = bool
    kms_key_id       = optional(string)
    location         = string
  })
  validation {
    condition     = startswith(var.evidence_store.endpoint, "https://")
    error_message = "evidence_store.endpoint must use https."
  }
}
