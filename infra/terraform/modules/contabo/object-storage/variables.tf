variable "bucket_prefix" {
  type = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,40}$", var.bucket_prefix))
    error_message = "bucket_prefix must be 3 to 41 lower-case letters, digits or hyphens."
  }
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
