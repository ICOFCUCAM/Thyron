# Provider-neutral contract of one region of THYRON's global control plane
# (M15, ADR-0040 decision 1; specification 10, section 4.1).
#
# The control plane runs active in every region of CONTROL_PLANE_REGIONS: a
# stateless API in each, one database writer, and a replica of it in each
# other region. Each region is its own stack; every stack passes the same
# region list through this module, which refuses a list or a placement that
# breaks those rules and says which database role the region holds. No
# region has a default: which provider regions host the control plane is the
# owner's decision.

variable "control_plane_regions" {
  description = "Every region the control plane runs in (at least two). The same list in every region's stack."
  type        = list(string)
  validation {
    condition     = length(var.control_plane_regions) >= 2
    error_message = "control_plane_regions must list at least two regions: the control plane runs active in several."
  }
  validation {
    condition     = length(distinct(var.control_plane_regions)) == length(var.control_plane_regions)
    error_message = "control_plane_regions must not list a region twice."
  }
  validation {
    condition     = alltrue([for r in var.control_plane_regions : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", r))])
    error_message = "control_plane_regions entries must be region codes: lower-case letters, digits and hyphens."
  }
}

variable "control_plane_regions_setting" {
  description = "The CONTROL_PLANE_REGIONS value of the Kubernetes overlays (comma-separated). Must name exactly the regions of control_plane_regions."
  type        = string
  validation {
    condition     = toset([for r in split(",", var.control_plane_regions_setting) : trimspace(r) if trimspace(r) != ""]) == toset(var.control_plane_regions)
    error_message = "control_plane_regions_setting (the overlays' CONTROL_PLANE_REGIONS) must name exactly the regions of control_plane_regions."
  }
}

variable "region" {
  description = "The region this stack builds. Must be one of control_plane_regions."
  type        = string
  validation {
    condition     = contains(var.control_plane_regions, var.region)
    error_message = "region must be one of control_plane_regions."
  }
}

variable "writer_region" {
  description = "The region whose database is the writer. Every other region holds a replica of it. After a promotion, set it to the promoted region in every stack."
  type        = string
  validation {
    condition     = contains(var.control_plane_regions, var.writer_region)
    error_message = "writer_region must be one of control_plane_regions."
  }
}

variable "backup_region" {
  description = "Another control-plane region that keeps this region's backup copies and key replica."
  type        = string
  validation {
    condition     = contains(var.control_plane_regions, var.backup_region)
    error_message = "backup_region must be one of control_plane_regions: the control plane keeps its copies only in its own regions."
  }
  validation {
    condition     = var.backup_region != var.region
    error_message = "backup_region must differ from region, so a backup survives the loss of the region."
  }
}

variable "writer_database_reference" {
  description = "Provider reference of the writer database (on AWS, its ARN: the writer region stack's database_reference output). Null in the writer region, required in every other."
  type        = string
  default     = null
  validation {
    condition     = (var.region == var.writer_region) == (var.writer_database_reference == null)
    error_message = "writer_database_reference is null in the writer region and required in every other region (the replica's source)."
  }
}
