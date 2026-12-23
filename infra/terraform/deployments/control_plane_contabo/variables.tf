# --- Placement (provider-neutral, checked by modules/control-plane-contract) ---
# No region has a default: the owner chooses the control-plane regions.

variable "control_plane_regions" {
  description = "Every region the global control plane runs in (at least two); the same list in every region's stack."
  type        = list(string)
}

variable "control_plane_regions_setting" {
  description = "CONTROL_PLANE_REGIONS as the Kubernetes overlays set it; must name the same regions."
  type        = string
}

variable "region" {
  description = "The region this stack builds."
  type        = string
}

variable "writer_region" {
  description = "The region that holds the database writer."
  type        = string
}

variable "backup_region" {
  description = "Another control-plane region that keeps this region's backup copies."
  type        = string
}

variable "writer_database_reference" {
  description = "The writer region stack's database_reference output (its database primary's public IPv4 address). Null in the writer region."
  type        = string
  default     = null
  validation {
    condition     = var.writer_database_reference == null || can(regex("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$", coalesce(var.writer_database_reference, "-")))
    error_message = "writer_database_reference must be the writer stack's database_reference: an IPv4 address."
  }
}

# --- Contabo placement: no default (Contabo's own default region is never used) ---

variable "contabo_region" {
  description = "Contabo's region for this region's servers (Contabo names them EU, US-central, US-east, US-west, SIN and others)."
  type        = string
  validation {
    condition     = length(trimspace(var.contabo_region)) > 0
    error_message = "contabo_region is required."
  }
}

variable "object_storage_id" {
  description = "Contabo object storage of this region's location (deployments/contabo_storage_location)."
  type        = string
}

variable "backup_object_storage_id" {
  description = "Contabo object storage of the backup region's location."
  type        = string
}

variable "s3_signing_region" {
  description = "Region name for S3 signatures at Contabo's endpoints."
  type        = string
}

# --- This region's resources -------------------------------------------------

variable "name" {
  description = "Resource name prefix for this region, e.g. thyron-cp-<region>."
  type        = string
}

variable "bucket_prefix" {
  description = "Prefix of this region's backup buckets."
  type        = string
}

variable "image_id" {
  description = "Contabo image id of Ubuntu 24.04 LTS."
  type        = string
}

variable "ssh_key_secret_ids" {
  description = "Contabo secret ids of the administrators' SSH public keys."
  type        = list(number)
}

variable "admin_cidrs" {
  description = "Operators' bastion or VPN egress addresses (SSH, and the Kubernetes API through SSH)."
  type        = list(string)
}

variable "peer_cidrs" {
  description = "The other control-plane regions' public_cidrs outputs. Empty on the first apply of a region; filled in on the second (README)."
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
  description = "DNS name of this region's database primary (its TLS certificate's name)."
  type        = string
}

variable "backup_retention_days" {
  type    = number
  default = 35
}
