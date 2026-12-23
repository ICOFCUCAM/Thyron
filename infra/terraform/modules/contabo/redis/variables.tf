variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "contabo_region" {
  type = string
}

variable "image_id" {
  type = string
}

variable "ssh_key_secret_ids" {
  type = list(number)
}

variable "admin_cidrs" {
  type = list(string)
}

variable "period_months" {
  type    = number
  default = 1
}

variable "product_id" {
  type = string
}
