# One per backup location at Hetzner and stack that keeps its copies there
# (D-48). No location has a default.

variable "region" {
  description = "THYRON region code of the backup location (e.g. hetzner-fi-hel1)."
  type        = string
}

variable "hetzner_location" {
  description = "Hetzner Object Storage location (e.g. hel1)."
  type        = string
}

variable "bucket_prefix" {
  type = string
}

variable "purposes" {
  type = set(string)
}
