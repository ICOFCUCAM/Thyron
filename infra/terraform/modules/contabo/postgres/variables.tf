# PostgreSQL 16 on two Contabo servers (Contabo offers no managed database):
# a primary and a streaming standby in the region, or, in a replica region,
# a cross-region standby of the writer and a standby cascading from it.
# Backups: pgBackRest, encrypted on the server, to object storage in this
# region and in the backup region, with WAL archiving for point-in-time recovery.

variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "contabo_region" {
  type = string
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

variable "product_id" {
  description = "Contabo product of the database servers (a VDS or dedicated product is advised for steady I/O)."
  type        = string
}

variable "role" {
  description = "writer (the primary is the writer) or replica (the first server follows writer_database_reference)."
  type        = string
  validation {
    condition     = contains(["writer", "replica"], var.role)
    error_message = "role must be writer or replica."
  }
}

variable "writer_database_reference" {
  description = "In a replica region: the writer's database_reference (its primary's public IPv4 address). Null for the writer."
  type        = string
  default     = null
  validation {
    condition     = var.writer_database_reference == null || can(cidrhost("${coalesce(var.writer_database_reference, "0.0.0.0")}/32", 0))
    error_message = "writer_database_reference must be an IPv4 address (the writer region's database_reference output)."
  }
}

variable "peer_cidrs" {
  description = "Public addresses (/32) allowed to reach PostgreSQL over the public network: other control-plane regions' database servers and cluster nodes. Empty for a data plane."
  type        = list(string)
  default     = []
}

variable "data_volume_gb" {
  description = "Size of the encrypted volume that holds every database file, in GB (less than the server's disk)."
  type        = number
  validation {
    condition     = var.data_volume_gb >= 20
    error_message = "data_volume_gb must be at least 20."
  }
}

variable "backup_retention_days" {
  type    = number
  default = 35
  validation {
    condition     = var.backup_retention_days >= 7
    error_message = "backup_retention_days must be at least 7."
  }
}

variable "object_storage_id" {
  description = "Contabo object storage of this region (deployments/contabo_storage_location)."
  type        = string
}

variable "backup_object_storage_id" {
  description = "Contabo object storage of the backup region: the second backup repository. Null when backup_copy_target is given."
  type        = string
  default     = null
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
  description = "Region name the S3 signature uses at Contabo's endpoints (Contabo's guides use \"default\"; to be confirmed with the account). Required."
  type        = string
}

variable "bucket_prefix" {
  description = "Prefix of the backup buckets' names (unique within the Contabo account)."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,40}$", var.bucket_prefix))
    error_message = "bucket_prefix must be 3 to 41 lower-case letters, digits or hyphens."
  }
}
