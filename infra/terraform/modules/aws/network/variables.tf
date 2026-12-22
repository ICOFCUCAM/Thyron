variable "name" {
  type = string
}

variable "cidr_block" {
  description = "VPC address range. Split into three tiers: public ingress, private application, isolated data."
  type        = string
  validation {
    condition     = can(cidrhost(var.cidr_block, 0)) && tonumber(split("/", var.cidr_block)[1]) <= 20
    error_message = "cidr_block must be a valid IPv4 range of /20 or larger."
  }
}

variable "availability_zone_count" {
  type    = number
  default = 3
  validation {
    condition     = var.availability_zone_count >= 2 && var.availability_zone_count <= 3
    error_message = "availability_zone_count must be 2 or 3 (high availability needs at least two zones)."
  }
}

variable "public_ingress" {
  description = "Allow internet-facing load balancers in the public tier. False for a Plane B or private network whose users arrive over the customer network."
  type        = bool
  default     = true
}

variable "app_egress" {
  description = "Outbound internet access for the application tier: nat (through NAT gateways in the public tier) or none (VPC endpoints and private links only)."
  type        = string
  default     = "nat"
  validation {
    condition     = contains(["nat", "none"], var.app_egress)
    error_message = "app_egress must be nat or none."
  }
}

variable "interface_endpoints" {
  description = "AWS service endpoints reachable privately from the application tier (needed when app_egress is none)."
  type        = list(string)
  default     = ["ecr.api", "ecr.dkr", "sts", "logs", "kms", "secretsmanager", "ec2", "eks", "eks-auth", "elasticloadbalancing", "aps-workspaces"]
}

variable "flow_log_kms_key_arn" {
  description = "Key for the VPC flow log group."
  type        = string
}

variable "flow_log_retention_days" {
  type    = number
  default = 365
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "cluster_name" {
  description = "Kubernetes cluster name, used for load balancer subnet discovery tags."
  type        = string
}
