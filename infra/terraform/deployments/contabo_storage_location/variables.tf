# Contabo object storage in one location, used by every THYRON stack there.
# No region has a default.

variable "contabo_region" {
  description = "Contabo object storage region (Contabo documents EU, US-central and SIN)."
  type        = string
}

variable "display_name" {
  type = string
}

variable "total_purchased_space_tb" {
  type = number
}

variable "auto_scaling_limit_tb" {
  type    = number
  default = null
}
