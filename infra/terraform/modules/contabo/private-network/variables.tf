variable "name" {
  type = string
}

variable "description" {
  type    = string
  default = ""
}

variable "contabo_region" {
  description = "Contabo region of the network; the same as its servers'. Required."
  type        = string
  validation {
    condition     = length(trimspace(var.contabo_region)) > 0
    error_message = "contabo_region is required."
  }
}

variable "instance_ids" {
  description = "Every server of the stack (Contabo adds its private-networking add-on to each)."
  type        = list(number)
}
