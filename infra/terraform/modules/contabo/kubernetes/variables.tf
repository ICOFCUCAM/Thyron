# A self-run Kubernetes cluster (k3s, embedded etcd) on Contabo servers:
# Contabo offers no managed Kubernetes.

variable "name" {
  description = "Cluster name, e.g. thyron-cp-<region>."
  type        = string
}

variable "region" {
  type = string
}

variable "contabo_region" {
  type = string
}

variable "image_id" {
  type = string
}

variable "ssh_key_secret_ids" {
  type = list(number)
}

variable "admin_cidrs" {
  type = list(string)
}

variable "period_months" {
  type    = number
  default = 1
}

variable "server_count" {
  description = "Control-plane (etcd) servers: an odd number, at least 3, so the cluster survives the loss of one."
  type        = number
  default     = 3
  validation {
    condition     = var.server_count >= 3 && var.server_count % 2 == 1
    error_message = "server_count must be odd and at least 3 (etcd quorum)."
  }
}

variable "server_product_id" {
  type = string
}

variable "agent_count" {
  description = "Worker servers (at least 3, so workloads spread over three servers)."
  type        = number
  validation {
    condition     = var.agent_count >= 3
    error_message = "agent_count must be at least 3."
  }
}

variable "agent_product_id" {
  type = string
}

variable "k3s_version" {
  description = "k3s release, e.g. v1.31.4+k3s1 (Kubernetes 1.31 or later)."
  type        = string
  validation {
    condition     = can(regex("^v1\\.(3[1-9]|[4-9][0-9])\\.[0-9]+\\+k3s[0-9]+$", var.k3s_version))
    error_message = "k3s_version must be a k3s release of Kubernetes 1.31 or later, e.g. v1.31.4+k3s1."
  }
}

variable "k3s_sha256" {
  description = "SHA-256 of that release's k3s binary (sha256sum-amd64.txt of the release). A server refuses any other binary."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.k3s_sha256))
    error_message = "k3s_sha256 must be 64 lower-case hex digits."
  }
}

variable "public_ingress" {
  description = "Open 80 and 443 on the workers' public addresses (the edge points at them; Contabo has no load balancer)."
  type        = bool
  default     = true
}
