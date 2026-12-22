variable "cluster_name" {
  type = string
}

variable "kubernetes_version" {
  type    = string
  default = "1.31"
  validation {
    condition     = can(regex("^1\\.[0-9]{2}$", var.kubernetes_version))
    error_message = "kubernetes_version must look like 1.31."
  }
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  description = "Private application-tier subnets for the control-plane interfaces and nodes."
  type        = list(string)
}

variable "endpoint_public_access" {
  description = "Expose the Kubernetes API endpoint publicly. False keeps it private to the VPC (required for private and hybrid Plane B)."
  type        = bool
  default     = false
}

variable "public_access_cidrs" {
  description = "Addresses allowed to reach a public endpoint. Never 0.0.0.0/0."
  type        = list(string)
  default     = []
  validation {
    condition     = !contains(var.public_access_cidrs, "0.0.0.0/0")
    error_message = "public_access_cidrs must not include 0.0.0.0/0."
  }
  validation {
    condition     = !var.endpoint_public_access || length(var.public_access_cidrs) > 0
    error_message = "a public endpoint needs an explicit public_access_cidrs list."
  }
}

variable "secrets_kms_key_arn" {
  description = "Key for envelope encryption of Kubernetes Secrets."
  type        = string
}

variable "cluster_admin_role_arns" {
  description = "IAM roles granted cluster administration through EKS access entries. Prefer just-in-time roles."
  type        = list(string)
  default     = []
}

variable "node_instance_types" {
  type    = list(string)
  default = ["m7i.xlarge"]
}

variable "node_min_size" {
  type    = number
  default = 3
}

variable "node_max_size" {
  type    = number
  default = 9
}

variable "node_desired_size" {
  type    = number
  default = 3
}

variable "log_retention_days" {
  type    = number
  default = 365
}

variable "log_kms_key_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}
