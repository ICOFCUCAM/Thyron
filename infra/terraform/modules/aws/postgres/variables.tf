variable "identifier" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "data_subnet_ids" {
  description = "Isolated data-tier subnets (no internet route)."
  type        = list(string)
  validation {
    condition     = length(var.data_subnet_ids) >= 2
    error_message = "the database needs data subnets in at least two availability zones."
  }
}

variable "client_security_group_ids" {
  description = "Security groups allowed to connect on 5432 (the Kubernetes cluster's)."
  type        = list(string)
}

variable "kms_key_arn" {
  description = "Key for storage, Performance Insights and the managed master password (THYRON-managed or customer-managed)."
  type        = string
}

variable "backup_kms_key_arn" {
  description = "Key in the backup region for replicated automated backups."
  type        = string
}

variable "allowed_backup_locations" {
  description = "Backup regions permitted by the deployment contract. The backup provider's region must be one of them."
  type        = list(string)
}

variable "high_availability" {
  description = "Primary with a synchronous standby in another availability zone (specification 10, section 4). Only development may turn it off."
  type        = bool
  default     = true
}

variable "engine_version" {
  type    = string
  default = "16.6"
  validation {
    condition     = can(regex("^16(\\.[0-9]+)?$", var.engine_version))
    error_message = "the schema targets PostgreSQL 16."
  }
}

variable "instance_class" {
  type    = string
  default = "db.r7g.xlarge"
}

variable "allocated_storage_gb" {
  type    = number
  default = 200
}

variable "max_allocated_storage_gb" {
  type    = number
  default = 2000
}

variable "backup_retention_days" {
  description = "Point-in-time recovery window (NFR-DR-01, NFR-DR-02: 35 days)."
  type        = number
  default     = 35
  validation {
    condition     = var.backup_retention_days >= 7 && var.backup_retention_days <= 35
    error_message = "backup_retention_days must be between 7 and 35."
  }
}

variable "database_name" {
  type    = string
  default = "thyron"
}

variable "master_username" {
  description = "Migration (owner) login. Its password is generated and kept in Secrets Manager by RDS, never in Terraform state."
  type        = string
  default     = "thyron_migrator"
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "read_replicas" {
  description = "Read replicas in the same region for the dashboards' read-only queries (M22; core-api DATABASE_READ_URL). 0, the default, creates none: the API then reads from the primary."
  type        = number
  default     = 0
  validation {
    condition     = var.read_replicas >= 0 && var.read_replicas <= 5
    error_message = "read_replicas must be between 0 and 5."
  }
}

variable "read_replica_instance_class" {
  description = "Instance class of the read replicas; the primary's when null."
  type        = string
  default     = null
}
