# --- Deployment contract -------------------------------------------------

variable "global_deployment_id" {
  description = "global.deployments.id, once THYRON staff have registered the platform deployment."
  type        = string
  default     = null
}

variable "country_code" {
  description = "For a national data plane: the ISO 3166-1 alpha-2 code of its country. Checked by the deployment contract."
  type        = string
  default     = null
}

variable "deployment_code" {
  description = "For a national data plane: its global.deployments.code (THYRON_DEPLOYMENT_CODE)."
  type        = string
  default     = null
}

variable "data_region" {
  description = "For a national data plane: the national environment's data region (THYRON_REGION)."
  type        = string
  default     = null
}

variable "allowed_data_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to store customer data."
  type        = list(string)
}

variable "allowed_processing_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to process customer data."
  type        = list(string)
}

variable "allowed_backup_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to keep backups and replicas."
  type        = list(string)
}

variable "allowed_access_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to administer the deployment from."
  type        = list(string)
}

variable "allowed_ai_processing_locations" {
  description = "Locations where an AI provider may process requests (the national environment's ai_processing_regions)."
  type        = list(string)
  default     = []
}

# Separate inputs for each location kind (specification 10, section 1.1): hybrid does not imply residency.

variable "data_storage_locations" {
  description = "Where customer data is stored. Must include the primary region."
  type        = list(string)
}

variable "processing_locations" {
  description = "Where customer data is processed. Must include the primary region."
  type        = list(string)
}

variable "backup_locations" {
  description = "Where backups and replicas are kept. Must include the backup region."
  type        = list(string)
}

variable "access_locations" {
  description = "Where operators administer the deployment from."
  type        = list(string)
}

variable "ai_processing_locations" {
  description = "Where the AI provider processes requests. Empty when AI is off."
  type        = list(string)
  default     = []
}

# --- Data plane -------------------------------------------------------------
# --- Placement on Contabo: no default (Contabo's own default region is never used) ---

variable "region" {
  description = "THYRON region code of this data plane: one of data_storage_locations and processing_locations."
  type        = string
}

variable "backup_region" {
  description = "THYRON region code of the backup location: one of backup_locations, not region."
  type        = string
}

variable "contabo_region" {
  description = "Contabo's region for the servers."
  type        = string
  validation {
    condition     = length(trimspace(var.contabo_region)) > 0
    error_message = "contabo_region is required."
  }
}

variable "object_storage_id" {
  description = "Contabo object storage of the region's location (deployments/contabo_storage_location)."
  type        = string
}

variable "backup_object_storage_id" {
  description = "Contabo object storage of the backup location, when the copies stay at Contabo. Null with backup_copy_target."
  type        = string
  default     = null
}

variable "backup_copy_target" {
  description = "The copies at a second provider (D-48): the backup_copy_target output of deployments/hetzner_backup_target, whose region must be backup_region. Null when the copies stay at Contabo (backup_object_storage_id)."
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

variable "evidence_store" {
  description = "The object-locked evidence store, checked with infra/tools/check_object_lock.py (modules/contabo/data-plane)."
  type = object({
    bucket           = string
    region           = string
    endpoint         = string
    force_path_style = bool
    kms_key_id       = optional(string)
    location         = string
  })
}

# --- Data plane -------------------------------------------------------------

variable "name" {
  description = "Deployment name, e.g. thyron-prod-shared."
  type        = string
}

variable "bucket_prefix" {
  type = string
}

variable "image_id" {
  description = "Contabo image id of Ubuntu 24.04 LTS."
  type        = string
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
  type = string
}

variable "backup_retention_days" {
  type    = number
  default = 35
}

variable "redis_product_id" {
  type = string
}
