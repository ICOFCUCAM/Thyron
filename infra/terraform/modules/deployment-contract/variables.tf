# Provider-neutral deployment contract.
#
# Every deployment stack passes its residency and key settings through this
# module. It refuses a configuration that breaks the contract and returns the
# deployment registration, whose keys are the columns of
# commercial.deployment_registrations (database/migrations/0004) that a
# deployment determines (id and registered_at are set by the database).

variable "technical_mode" {
  description = "Technical deployment mode (specification 10, section 1.1)."
  type        = string
  validation {
    condition     = contains(["shared_cloud", "dedicated_cloud", "private", "hybrid"], var.technical_mode)
    error_message = "technical_mode must be shared_cloud, dedicated_cloud, private or hybrid."
  }
}

variable "tenant_id" {
  description = "Customer tenant (organisation.tenants.id). Null for the shared cloud, where each tenant is registered at onboarding with these locations."
  type        = string
  default     = null
  validation {
    condition     = var.tenant_id == null || can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.tenant_id))
    error_message = "tenant_id must be a lower-case UUID or null."
  }
  validation {
    condition     = (var.technical_mode == "shared_cloud") == (var.tenant_id == null)
    error_message = "tenant_id must be null for shared_cloud and set for dedicated_cloud, private and hybrid (one customer per deployment)."
  }
}

variable "licence_id" {
  description = "Licence the deployment serves (commercial.licences.id). Null for the shared cloud."
  type        = string
  default     = null
  validation {
    condition     = var.licence_id == null || can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.licence_id))
    error_message = "licence_id must be a lower-case UUID or null."
  }
  validation {
    condition     = (var.tenant_id == null) == (var.licence_id == null)
    error_message = "tenant_id and licence_id are set together or not at all."
  }
}

variable "global_deployment_id" {
  description = "Platform deployment (global.deployments.id) this stack implements, once registered by THYRON staff. Null until then."
  type        = string
  default     = null
  validation {
    condition     = var.global_deployment_id == null || can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", var.global_deployment_id))
    error_message = "global_deployment_id must be a lower-case UUID or null."
  }
}

# --- What the contract and the national configuration allow -----------------

variable "allowed_data_locations" {
  description = "Locations where customer data may be stored (contract and jurisdiction profile)."
  type        = list(string)
  validation {
    condition     = length(var.allowed_data_locations) > 0
    error_message = "allowed_data_locations must name at least one location."
  }
}

variable "allowed_processing_locations" {
  description = "Locations where customer data may be processed."
  type        = list(string)
  validation {
    condition     = length(var.allowed_processing_locations) > 0
    error_message = "allowed_processing_locations must name at least one location."
  }
}

variable "allowed_backup_locations" {
  description = "Locations where backups and replicas may be kept."
  type        = list(string)
  validation {
    condition     = length(var.allowed_backup_locations) > 0
    error_message = "allowed_backup_locations must name at least one location."
  }
}

variable "allowed_access_locations" {
  description = "Locations from which operators may administer the deployment."
  type        = list(string)
  validation {
    condition     = length(var.allowed_access_locations) > 0
    error_message = "allowed_access_locations must name at least one location."
  }
}

variable "allowed_ai_processing_locations" {
  description = "Locations where an AI provider may process requests (the national environment's ai_processing_regions). Empty means no AI processing is allowed."
  type        = list(string)
  default     = []
}

# --- What this deployment actually uses ---------------------------------------

variable "data_storage_locations" {
  description = "Where this deployment stores customer data (primary database and object storage)."
  type        = list(string)
  validation {
    condition     = length(var.data_storage_locations) > 0 && alltrue([for l in var.data_storage_locations : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", l))])
    error_message = "data_storage_locations must name at least one location, each lower-case letters, digits and hyphens."
  }
  validation {
    condition     = length(setsubtract(var.data_storage_locations, var.allowed_data_locations)) == 0
    error_message = "data_storage_locations includes a location outside allowed_data_locations."
  }
}

variable "processing_locations" {
  description = "Where this deployment processes customer data (compute clusters)."
  type        = list(string)
  validation {
    condition     = length(var.processing_locations) > 0 && alltrue([for l in var.processing_locations : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", l))])
    error_message = "processing_locations must name at least one location, each lower-case letters, digits and hyphens."
  }
  validation {
    condition     = length(setsubtract(var.processing_locations, var.allowed_processing_locations)) == 0
    error_message = "processing_locations includes a location outside allowed_processing_locations."
  }
}

variable "backup_locations" {
  description = "Where backups, point-in-time recovery logs and storage replicas are kept."
  type        = list(string)
  validation {
    condition     = length(var.backup_locations) > 0 && alltrue([for l in var.backup_locations : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", l))])
    error_message = "backup_locations must name at least one location, each lower-case letters, digits and hyphens."
  }
  validation {
    condition     = length(setsubtract(var.backup_locations, var.allowed_backup_locations)) == 0
    error_message = "backup_locations includes a location outside allowed_backup_locations."
  }
}

variable "access_locations" {
  description = "Where operators administer the deployment from."
  type        = list(string)
  validation {
    condition     = length(var.access_locations) > 0 && alltrue([for l in var.access_locations : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", l))])
    error_message = "access_locations must name at least one location, each lower-case letters, digits and hyphens."
  }
  validation {
    condition     = length(setsubtract(var.access_locations, var.allowed_access_locations)) == 0
    error_message = "access_locations includes a location outside allowed_access_locations."
  }
}

variable "ai_processing_locations" {
  description = "Where the AI provider processes this deployment's requests. Empty when AI is switched off."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for l in var.ai_processing_locations : can(regex("^[a-z0-9][a-z0-9-]{1,40}$", l))])
    error_message = "ai_processing_locations entries must be lower-case letters, digits and hyphens."
  }
  validation {
    condition     = length(setsubtract(var.ai_processing_locations, var.allowed_ai_processing_locations)) == 0
    error_message = "ai_processing_locations includes a location outside allowed_ai_processing_locations."
  }
}

# --- Keys and access ------------------------------------------------------------

variable "customer_managed_keys_required" {
  description = "The contract requires customer-managed keys for database, object storage and vault encryption."
  type        = bool
  default     = false
}

variable "customer_key_references" {
  description = "Identifiers of the customer-managed keys in use (for AWS, KMS key ARNs). Empty when THYRON manages the keys."
  type        = list(string)
  default     = []
  validation {
    condition     = !var.customer_managed_keys_required || length(var.customer_key_references) > 0
    error_message = "customer_managed_keys_required is true but no customer key is given in customer_key_references."
  }
  validation {
    condition     = var.technical_mode != "shared_cloud" || length(var.customer_key_references) == 0
    error_message = "the shared cloud uses THYRON-managed keys; customer-managed keys need a dedicated_cloud, private or hybrid deployment."
  }
  validation {
    condition     = var.technical_mode != "hybrid" || length(var.customer_key_references) > 0
    error_message = "a hybrid deployment's private data plane is encrypted with customer-controlled keys (specification 10, section 2.2); give customer_key_references."
  }
}

variable "vendor_standing_access" {
  description = "THYRON staff hold standing administrative access to the data plane. Must be false for private deployments (specification 10, section 6.3)."
  type        = bool
  default     = false
  validation {
    condition     = var.technical_mode != "private" || !var.vendor_standing_access
    error_message = "a private (customer-operated) deployment gives THYRON no standing access; vendor support uses just-in-time access granted by the customer."
  }
}

# --- The national data plane this deployment is (M16) ------------------------
# Set for a data plane THYRON operates for a country (deployments/shared_cloud
# through the national_data_plane root). Null for a customer deployment that
# does not name them. No country or region has a default.

variable "country_code" {
  description = "ISO 3166-1 alpha-2 code of the country whose national environment this data plane serves (global.countries.iso_code). Null when not a national data plane."
  type        = string
  default     = null
  validation {
    condition     = var.country_code == null || can(regex("^[A-Z]{2}$", var.country_code))
    error_message = "country_code must be an ISO 3166-1 alpha-2 code in capitals (global.countries.iso_code)."
  }
}

variable "deployment_code" {
  description = "Code of the platform deployment (global.deployments.code), the overlay's THYRON_DEPLOYMENT_CODE. Null when not a national data plane."
  type        = string
  default     = null
  validation {
    condition     = var.deployment_code == null || can(regex("^[a-z0-9][a-z0-9-]{1,62}$", var.deployment_code))
    error_message = "deployment_code must be lower-case letters, digits and hyphens (2 to 63), as THYRON_DEPLOYMENT_CODE."
  }
  validation {
    condition     = (var.country_code == null) == (var.deployment_code == null)
    error_message = "country_code and deployment_code are set together: a national data plane names both."
  }
}

variable "data_region" {
  description = "The national environment's data region (national.environments.data_region), the overlay's THYRON_REGION. Null when not a national data plane."
  type        = string
  default     = null
  validation {
    condition     = (var.deployment_code == null) == (var.data_region == null)
    error_message = "data_region is set exactly when deployment_code is: a national data plane serves one data region."
  }
  validation {
    condition     = var.data_region == null || (contains(var.data_storage_locations, coalesce(var.data_region, "-")) && contains(var.processing_locations, coalesce(var.data_region, "-")))
    error_message = "data_region must be one of data_storage_locations and processing_locations: the country's data is stored and processed in its data region."
  }
  validation {
    condition     = var.data_region == null || !contains(var.backup_locations, coalesce(var.data_region, "-"))
    error_message = "the data region cannot also be the backup location: backups of a national data plane survive the loss of its region."
  }
}
