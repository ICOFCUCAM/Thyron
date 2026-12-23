# --- Placement (provider-neutral, checked by modules/control-plane-contract) ---
# No region has a default: the owner chooses the control-plane regions.

variable "control_plane_regions" {
  description = "Every region the global control plane runs in (at least two); the same list in every region's stack."
  type        = list(string)
}

variable "control_plane_regions_setting" {
  description = "CONTROL_PLANE_REGIONS as the Kubernetes overlays set it; must name the same regions."
  type        = string
}

variable "region" {
  description = "The region this stack builds."
  type        = string
}

variable "writer_region" {
  description = "The region that holds the database writer."
  type        = string
}

variable "backup_region" {
  description = "Another control-plane region that keeps this region's backup copies."
  type        = string
}

variable "writer_database_reference" {
  description = "The writer region stack's database_reference output. Null in the writer region."
  type        = string
  default     = null
}

# --- This region's resources -------------------------------------------------

variable "name" {
  description = "Resource name prefix for this region, e.g. thyron-cp-<region>."
  type        = string
}

variable "cidr_block" {
  description = "Address range of this region's network (distinct per region)."
  type        = string
}

variable "key_administrator_arns" {
  type    = list(string)
  default = []
}

variable "cluster_admin_role_arns" {
  type    = list(string)
  default = []
}

variable "node_min_size" {
  type    = number
  default = 3
}

variable "node_max_size" {
  type    = number
  default = 6
}

variable "database_instance_class" {
  type    = string
  default = "db.r7g.large"
}

variable "backup_retention_days" {
  type    = number
  default = 35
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
