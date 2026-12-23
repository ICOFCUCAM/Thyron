variable "contabo_region" {
  description = "Contabo object storage region (Contabo documents EU, US-central and SIN). Required: Contabo's own default is never used."
  type        = string
  validation {
    condition     = length(trimspace(var.contabo_region)) > 0
    error_message = "contabo_region is required."
  }
}

variable "display_name" {
  type = string
}

variable "total_purchased_space_tb" {
  description = "Space bought, in TB."
  type        = number
}

variable "auto_scaling_limit_tb" {
  description = "Upper limit of Contabo's monthly automatic upgrade, in TB; null turns it off."
  type        = number
  default     = null
}
