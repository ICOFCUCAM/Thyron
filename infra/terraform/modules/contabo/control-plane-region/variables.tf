# One region of the global control plane on Contabo: the provider module
# behind modules/control-plane-contract (see its README, "Provider module
# interface"). No region has a default.

variable "name" {
  description = "Resource name prefix, e.g. thyron-cp-<region>."
  type        = string
}

variable "region" {
  description = "THYRON region code (checked by the contract)."
  type        = string
}

variable "backup_region" {
  type = string
}

variable "role" {
  description = "From the contract: writer or replica."
  type        = string
}

variable "writer_database_reference" {
  type    = string
  default = null
}

variable "contabo_region" {
  description = "Contabo's region for this region's servers. Required, no default."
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

variable "peer_cidrs" {
  description = "Public addresses of the other control-plane regions' nodes and database servers (their stacks' public_cidrs output): they reach this region's database (replication, and the API in every region writes to the writer)."
  type        = list(string)
  default     = []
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

variable "database_product_id" {
  type = string
}

variable "database_volume_gb" {
  type = number
}

variable "database_host_name" {
  description = "DNS name of this region's database primary, as its TLS certificate names it (DNS is managed outside Contabo)."
  type        = string
}

variable "backup_retention_days" {
  type    = number
  default = 35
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

variable "bucket_prefix" {
  type = string
}
