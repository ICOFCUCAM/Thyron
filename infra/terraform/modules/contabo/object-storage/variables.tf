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
  type = string
}
