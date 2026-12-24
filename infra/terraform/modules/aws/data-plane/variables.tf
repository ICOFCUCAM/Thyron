variable "name" {
  description = "Deployment name, e.g. thyron-prod-shared. Used for resource names."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,30}$", var.name))
    error_message = "name must be 3 to 31 lower-case letters, digits or hyphens, starting with a letter."
  }
}

variable "bucket_prefix" {
  description = "Globally unique prefix for the storage buckets."
  type        = string
}

variable "cidr_block" {
  type = string
}

variable "public_ingress" {
  type    = bool
  default = true
}

variable "app_egress" {
  type    = string
  default = "nat"
}

variable "key_mode" {
  type    = string
  default = "vendor_managed"
}

variable "customer_key_arn" {
  type    = string
  default = null
}

variable "customer_backup_key_arn" {
  type    = string
  default = null
}

variable "key_administrator_arns" {
  type    = list(string)
  default = []
}

variable "cluster_admin_role_arns" {
  type    = list(string)
  default = []
}

variable "kubernetes_version" {
  type    = string
  default = "1.31"
}

variable "endpoint_public_access" {
  type    = bool
  default = false
}

variable "public_access_cidrs" {
  type    = list(string)
  default = []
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

variable "high_availability" {
  type    = bool
  default = true
}

variable "database_instance_class" {
  type    = string
  default = "db.r7g.xlarge"
}

variable "database_read_replicas" {
  description = "Read replicas for the dashboards' read-only queries (M22). 0, the default, creates none."
  type        = number
  default     = 0
}

variable "backup_retention_days" {
  type    = number
  default = 35
}

variable "backup_locations" {
  description = "The deployment's backup locations (already checked against the contract)."
  type        = list(string)
}

variable "redis_node_type" {
  type    = string
  default = "cache.r7g.large"
}

variable "evidence_retention_days" {
  type    = number
  default = 3650
}

variable "alert_subscriptions" {
  type = list(object({
    protocol = string
    endpoint = string
  }))
  default = []
}

variable "tags" {
  type    = map(string)
  default = {}
}
