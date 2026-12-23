# A group of Contabo servers with one role, their cloud-init and their
# Contabo firewall. The region has no default: it is the owner's choice.

variable "name" {
  description = "Name prefix of the group's servers, e.g. thyron-cp-<region>-db."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,50}$", var.name))
    error_message = "name must be 3 to 51 lower-case letters, digits or hyphens, starting with a letter."
  }
}

variable "role" {
  description = "k8s-server, k8s-agent, postgres or redis."
  type        = string
  validation {
    condition     = contains(["k8s-server", "k8s-agent", "postgres", "redis"], var.role)
    error_message = "role must be k8s-server, k8s-agent, postgres or redis."
  }
}

variable "server_count" {
  type = number
  validation {
    condition     = var.server_count >= 1 && floor(var.server_count) == var.server_count
    error_message = "server_count must be a whole number, at least 1."
  }
}

variable "region" {
  description = "THYRON region code of the stack (recorded on each server)."
  type        = string
}

variable "contabo_region" {
  description = "Contabo's region for the servers (e.g. as Contabo names them: EU, US-central, US-east, US-west, SIN). Required: Contabo's own default is never used."
  type        = string
  validation {
    condition     = length(trimspace(var.contabo_region)) > 0
    error_message = "contabo_region is required."
  }
}

variable "product_id" {
  description = "Contabo product id of the servers' size (see Contabo's product list)."
  type        = string
}

variable "image_id" {
  description = "Contabo image id: Ubuntu 24.04 LTS (cloud-init and PostgreSQL 16 come from it)."
  type        = string
}

variable "ssh_key_secret_ids" {
  description = "Contabo secret ids of the administrators' SSH public keys (created outside Terraform; public keys only)."
  type        = list(number)
  validation {
    condition     = length(var.ssh_key_secret_ids) > 0
    error_message = "at least one SSH public key is required: servers have no password login."
  }
}

variable "period_months" {
  description = "Contabo contract period of each server: 1, 3, 6 or 12 months."
  type        = number
  default     = 1
  validation {
    condition     = contains([1, 3, 6, 12], var.period_months)
    error_message = "period_months must be 1, 3, 6 or 12."
  }
}

variable "admin_cidrs" {
  description = "Addresses allowed to reach SSH (the operators' bastion or VPN egress)."
  type        = list(string)
  validation {
    condition     = length(var.admin_cidrs) > 0 && alltrue([for c in var.admin_cidrs : can(cidrhost(c, 0)) && c != "0.0.0.0/0"])
    error_message = "admin_cidrs must list address ranges, never 0.0.0.0/0."
  }
}

variable "public_tcp_ports" {
  description = "Ports open to anyone on the public interface (ingress nodes only)."
  type        = list(number)
  default     = []
}

variable "peer_cidrs" {
  description = "Public addresses of peers (other regions' servers) allowed to reach peer_tcp_ports."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for c in var.peer_cidrs : can(cidrhost(c, 0)) && c != "0.0.0.0/0"])
    error_message = "peer_cidrs must list address ranges, never 0.0.0.0/0."
  }
}

variable "peer_tcp_ports" {
  type    = list(number)
  default = []
}

variable "private_tcp_ports" {
  description = "Ports open on the private network."
  type        = list(number)
  default     = []
}

variable "private_udp_ports" {
  type    = list(number)
  default = []
}

variable "packages" {
  description = "Ubuntu packages of the role."
  type        = list(string)
  default     = []
}

variable "files" {
  description = "Files of the role for cloud-init: path, content, permissions. Never a secret: user data is stored in Terraform state and at Contabo."
  type = list(object({
    path        = string
    content     = string
    permissions = string
  }))
  default = []
}

variable "runcmd" {
  description = "Commands cloud-init runs at the end of the first boot."
  type        = list(list(string))
  default     = []
}

variable "node_settings" {
  description = "Extra non-secret settings written to /etc/thyron/node.json."
  type        = map(string)
  default     = {}
}
