# --- Deployment contract -------------------------------------------------

variable "tenant_id" {
  description = "Customer tenant (organisation.tenants.id)."
  type        = string
}

variable "licence_id" {
  description = "Licence the deployment serves (commercial.licences.id)."
  type        = string
}

variable "global_deployment_id" {
  description = "global.deployments.id, once THYRON staff have registered the platform deployment."
  type        = string
  default     = null
}

variable "allowed_data_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to store customer data."
  type        = list(string)
}

variable "allowed_processing_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to process customer data."
  type        = list(string)
}

variable "allowed_backup_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to keep backups and replicas."
  type        = list(string)
}

variable "allowed_access_locations" {
  description = "Locations where the contract and jurisdiction profile allow THYRON to administer the deployment from."
  type        = list(string)
}

variable "allowed_ai_processing_locations" {
  description = "Locations where an AI provider may process requests (the national environment's ai_processing_regions)."
  type        = list(string)
  default     = []
}

# Separate inputs for each location kind (specification 10, section 1.1): hybrid does not imply residency.

variable "data_storage_locations" {
  description = "Where customer data is stored. Must include the primary region."
  type        = list(string)
}

variable "processing_locations" {
  description = "Where customer data is processed. Must include the primary region."
  type        = list(string)
}

variable "backup_locations" {
  description = "Where backups and replicas are kept. Must include the backup region."
  type        = list(string)
}

variable "access_locations" {
  description = "Where operators administer the deployment from."
  type        = list(string)
}

variable "ai_processing_locations" {
  description = "Where the AI provider processes requests. Empty when AI is off."
  type        = list(string)
  default     = []
}

variable "customer_managed_keys_required" {
  description = "The contract requires customer-managed keys."
  type        = bool
  default     = true
}

# --- Data plane -------------------------------------------------------------

variable "name" {
  description = "Deployment name, e.g. thyron-prod-shared."
  type        = string
}

variable "bucket_prefix" {
  description = "Globally unique prefix for storage buckets."
  type        = string
}

variable "cidr_block" {
  description = "Address range of the deployment network."
  type        = string
}

variable "public_ingress" {
  description = "Public load balancer subnets. Off by default: users reach the service through the customer network."
  type        = bool
  default     = false
}

variable "app_egress" {
  description = "nat or none (VPC endpoints only)."
  type        = string
  default     = "nat"
}

variable "key_mode" {
  description = "vendor_managed, customer_imported or customer_provided (see modules/aws/kms)."
  type        = string
  default     = "customer_provided"
}

variable "customer_key_arn" {
  description = "Customer key in the primary region (key_mode customer_provided)."
  type        = string
  default     = null
}

variable "customer_backup_key_arn" {
  description = "Customer key in the backup region (key_mode customer_provided)."
  type        = string
  default     = null
}

variable "key_administrator_arns" {
  description = "Principals that administer keys created by this stack."
  type        = list(string)
  default     = []
}

variable "cluster_admin_role_arns" {
  description = "Roles with Kubernetes cluster administration (just-in-time roles)."
  type        = list(string)
  default     = []
}

variable "kubernetes_version" {
  description = "EKS version."
  type        = string
  default     = "1.31"
}

# The cluster API stays private for customer-operated planes.

variable "node_instance_types" {
  description = "Node instance types."
  type        = list(string)
  default     = ["m7i.xlarge"]
}

variable "node_min_size" {
  description = "Minimum nodes."
  type        = number
  default     = 3
}

variable "node_max_size" {
  description = "Maximum nodes."
  type        = number
  default     = 9
}

variable "high_availability" {
  description = "Database standby and Redis replicas across zones. Only development may turn it off."
  type        = bool
  default     = true
}

variable "database_instance_class" {
  description = "PostgreSQL instance class."
  type        = string
  default     = "db.r7g.xlarge"
}

variable "backup_retention_days" {
  description = "Point-in-time recovery window (NFR-DR-04)."
  type        = number
  default     = 35
}

variable "redis_node_type" {
  description = "Redis node type."
  type        = string
  default     = "cache.r7g.large"
}

variable "evidence_retention_days" {
  description = "Default write-once retention for evidence objects."
  type        = number
  default     = 3650
}

variable "alert_subscriptions" {
  description = "Alert routes."
  type        = list(object({ protocol = string, endpoint = string }))
  default     = []
}

variable "tags" {
  description = "Tags for every resource."
  type        = map(string)
  default     = {}
}

variable "control_plane_account_id" {
  description = "THYRON control-plane (Plane A) AWS account."
  type        = string
}

variable "control_plane_service_name" {
  description = "PrivateLink service name from the Plane A stack (output service_name)."
  type        = string
}
