variable "name" {
  description = "Bucket name prefix; must be globally unique, e.g. thyron-prod-shared-use1."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,40}$", var.name))
    error_message = "name must be 3 to 41 lower-case letters, digits or hyphens."
  }
}

variable "kms_key_arn" {
  type = string
}

variable "backup_kms_key_arn" {
  type = string
}

variable "allowed_backup_locations" {
  description = "Regions where replicas may be kept. The backup provider's region must be one of them."
  type        = list(string)
}

variable "evidence_retention_mode" {
  description = "Object lock mode for evidence. COMPLIANCE: nobody, including the account root, can shorten retention or delete a locked version."
  type        = string
  default     = "COMPLIANCE"
  validation {
    condition     = contains(["COMPLIANCE", "GOVERNANCE"], var.evidence_retention_mode)
    error_message = "evidence_retention_mode must be COMPLIANCE or GOVERNANCE."
  }
}

variable "evidence_retention_days" {
  description = "Default write-once retention for evidence objects."
  type        = number
  default     = 3650
  validation {
    condition     = var.evidence_retention_days >= 365
    error_message = "evidence is retained write-once for at least 365 days."
  }
}

variable "content_noncurrent_days" {
  description = "Days a replaced or deleted content version is kept before it expires (35 to match backups)."
  type        = number
  default     = 35
}

variable "tags" {
  type    = map(string)
  default = {}
}
