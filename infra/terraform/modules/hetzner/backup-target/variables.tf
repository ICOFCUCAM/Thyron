# A backup target at a second provider (D-48): Hetzner Object Storage in one
# location. No location has a default: the owner chooses it per country.

variable "region" {
  description = "THYRON region code of this backup location, as the national environment's backup_region names it (e.g. hetzner-fi-hel1)."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,40}$", var.region))
    error_message = "region must be a THYRON region code: 3 to 41 lower-case letters, digits or hyphens."
  }
}

variable "hetzner_location" {
  description = "Hetzner's Object Storage location (Hetzner documents fsn1, nbg1 and hel1). It is also the S3 signing region."
  type        = string
  validation {
    condition     = can(regex("^[a-z]{3}[0-9]$", var.hetzner_location))
    error_message = "hetzner_location must be a Hetzner location code such as hel1."
  }
}

variable "bucket_prefix" {
  description = "Prefix of the buckets' names. Hetzner bucket names are unique across all its customers and locations."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{2,40}$", var.bucket_prefix))
    error_message = "bucket_prefix must be 3 to 41 lower-case letters, digits or hyphens."
  }
}

variable "purposes" {
  description = "One private bucket per purpose: pgbackrest (the database's second backup repository) and, for a data plane, content (the content copy)."
  type        = set(string)
  validation {
    condition     = length(var.purposes) > 0 && alltrue([for p in var.purposes : contains(["pgbackrest", "content"], p)])
    error_message = "purposes are pgbackrest and/or content."
  }
}
