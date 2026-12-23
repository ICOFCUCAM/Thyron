# The AWS reference implementation of one control-plane region. It takes what
# modules/control-plane-contract decided (region, role, writer reference)
# and returns what every provider implementation returns (outputs.tf). It is a
# reference, not a decision: the owner has not chosen the cloud provider.

variable "name" {
  description = "Name of this region's control plane, e.g. thyron-cp-<region>. Used for resource names."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,30}$", var.name))
    error_message = "name must be 3 to 31 lower-case letters, digits or hyphens, starting with a letter."
  }
}

variable "region" {
  description = "The region the contract placed this stack in; the provider's region must be it."
  type        = string
}

variable "backup_region" {
  description = "The control-plane region that keeps backup copies; the backup provider's region must be it."
  type        = string
}

variable "role" {
  description = "writer or replica (from the contract)."
  type        = string
  validation {
    condition     = contains(["writer", "replica"], var.role)
    error_message = "role must be writer or replica."
  }
}

variable "writer_database_reference" {
  description = "ARN of the writer database (replica regions only)."
  type        = string
  default     = null
  validation {
    condition     = var.writer_database_reference == null || can(regex("^arn:[a-z-]+:rds:[a-z0-9-]+:[0-9]{12}:db:[a-z][a-z0-9-]*$", var.writer_database_reference))
    error_message = "writer_database_reference must be the ARN of an RDS database instance."
  }
}

variable "cidr_block" {
  type = string
}

variable "public_ingress" {
  description = "Public load balancer subnets (the edge reaches the staff console and the health endpoint through them)."
  type        = bool
  default     = true
}

variable "key_administrator_arns" {
  type    = list(string)
  default = []
}

variable "cluster_admin_role_arns" {
  description = "Just-in-time administrator roles (NFR-SE-09)."
  type        = list(string)
  default     = []
}

variable "kubernetes_version" {
  type    = string
  default = "1.31"
}

variable "node_instance_types" {
  type    = list(string)
  default = ["m7i.large"]
}

variable "node_min_size" {
  description = "The control plane's API is stateless and small; three nodes keep it across zones."
  type        = number
  default     = 3
}

variable "node_max_size" {
  type    = number
  default = 6
}

variable "database_instance_class" {
  description = "The global registries are small; the same class in every region, so a promoted replica carries the writer's load."
  type        = string
  default     = "db.r7g.large"
}

variable "engine_version" {
  type    = string
  default = "16.6"
  validation {
    condition     = can(regex("^16(\\.[0-9]+)?$", var.engine_version))
    error_message = "the schema targets PostgreSQL 16."
  }
}

variable "allocated_storage_gb" {
  type    = number
  default = 100
}

variable "backup_retention_days" {
  description = "Point-in-time recovery window (NFR-DR-02). Kept on replicas too, so a promoted replica keeps it."
  type        = number
  default     = 35
  validation {
    condition     = var.backup_retention_days >= 7 && var.backup_retention_days <= 35
    error_message = "backup_retention_days must be between 7 and 35."
  }
}

variable "deletion_protection" {
  type    = bool
  default = true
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
