variable "name" {
  description = "Prefix for key aliases, e.g. thyron-prod-shared."
  type        = string
}

variable "key_mode" {
  description = <<-EOT
    vendor_managed:    THYRON creates and rotates the key in the deployment account.
    customer_imported: the key is created without key material; the customer imports its own material (BYOK) out of band.
    customer_provided: the customer gives existing key ARNs (its own account, an HSM-backed custom key store or an external key store).
  EOT
  type        = string
  default     = "vendor_managed"
  validation {
    condition     = contains(["vendor_managed", "customer_imported", "customer_provided"], var.key_mode)
    error_message = "key_mode must be vendor_managed, customer_imported or customer_provided."
  }
}

variable "customer_key_arn" {
  description = "Customer key in the primary region (key_mode customer_provided)."
  type        = string
  default     = null
  validation {
    condition     = var.key_mode != "customer_provided" || (var.customer_key_arn != null && can(regex("^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/", var.customer_key_arn)))
    error_message = "key_mode customer_provided needs customer_key_arn, a KMS key ARN."
  }
}

variable "customer_backup_key_arn" {
  description = "Customer key in the backup region (key_mode customer_provided)."
  type        = string
  default     = null
  validation {
    condition     = var.key_mode != "customer_provided" || (var.customer_backup_key_arn != null && can(regex("^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/", var.customer_backup_key_arn)))
    error_message = "key_mode customer_provided needs customer_backup_key_arn, a KMS key ARN in the backup region."
  }
}

variable "key_administrator_arns" {
  description = "IAM principals allowed to administer keys created here (not to use them)."
  type        = list(string)
  default     = []
}

variable "deletion_window_in_days" {
  type    = number
  default = 30
  validation {
    condition     = var.deletion_window_in_days >= 7 && var.deletion_window_in_days <= 30
    error_message = "deletion_window_in_days must be between 7 and 30."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
