# The data plane of one country that THYRON operates (M16): the first launch
# country's, or any later one's. Every placement input is required and has no
# default: the country, its regions, its backup locations and its deployment
# code are the owner's decision and come from the country's jurisdiction
# profile and national environment. The deployment contract checks them.

# --- The country -----------------------------------------------------------

variable "country_code" {
  description = "ISO 3166-1 alpha-2 code of the country (global.countries.iso_code)."
  type        = string
}

variable "deployment_code" {
  description = "global.deployments.code of this data plane; the overlay's THYRON_DEPLOYMENT_CODE."
  type        = string
}

variable "global_deployment_id" {
  description = "global.deployments.id once staff have registered the deployment; null until then."
  type        = string
  default     = null
}

# --- Where the data is (national.environments and the jurisdiction profile) -

variable "data_region" {
  description = "The national environment's data region (national.environments.data_region): the provider region that stores and processes the country's data; the overlay's THYRON_REGION."
  type        = string
}

variable "backup_region" {
  description = "The provider region that keeps backups and storage replicas. Must be an allowed backup location of the jurisdiction profile."
  type        = string
}

variable "allowed_data_locations" {
  description = "Locations the jurisdiction profile allows for stored data."
  type        = list(string)
}

variable "allowed_processing_locations" {
  description = "Locations the jurisdiction profile allows for processing."
  type        = list(string)
}

variable "allowed_backup_locations" {
  description = "Locations the jurisdiction profile allows for backups and replicas."
  type        = list(string)
}

variable "allowed_access_locations" {
  description = "Locations operators may administer the data plane from."
  type        = list(string)
}

variable "access_locations" {
  description = "Where THYRON's operators administer this data plane from."
  type        = list(string)
}

variable "allowed_ai_processing_locations" {
  description = "The national environment's ai_processing_regions. Empty: no AI processing."
  type        = list(string)
}

variable "ai_processing_locations" {
  description = "Where the AI provider processes this country's requests. Empty when AI is off."
  type        = list(string)
}

# --- Account and sizing ------------------------------------------------------

variable "account_id" {
  description = "The provider account of this country's data plane (one per country)."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be a 12-digit AWS account ID."
  }
}

variable "deploy_role_arn" {
  description = "Role the release pipeline assumes in that account."
  type        = string
}

variable "name" {
  description = "Resource name prefix, e.g. thyron-<deployment code>."
  type        = string
}

variable "bucket_prefix" {
  description = "Globally unique prefix for the storage buckets."
  type        = string
}

variable "cidr_block" {
  description = "Address range of the data plane network."
  type        = string
}

variable "cluster_admin_role_arns" {
  description = "Just-in-time administrator roles (NFR-SE-09)."
  type        = list(string)
  default     = []
}

variable "node_min_size" {
  type    = number
  default = 3
}

variable "node_max_size" {
  type    = number
  default = 12
}

variable "database_instance_class" {
  type    = string
  default = "db.r7g.xlarge"
}

variable "redis_node_type" {
  type    = string
  default = "cache.r7g.large"
}

variable "alert_subscriptions" {
  type = list(object({
    protocol = string
    endpoint = string
  }))
  default = []
}
