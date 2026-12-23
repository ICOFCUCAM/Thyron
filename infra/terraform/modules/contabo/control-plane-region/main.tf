# The control plane holds no tenant data, no evidence and no content buckets:
# a Kubernetes cluster, the registries' database (writer or cross-region
# replica) and its backups.

module "kubernetes" {
  source = "../kubernetes"

  name               = var.name
  region             = var.region
  contabo_region     = var.contabo_region
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  admin_cidrs        = var.admin_cidrs
  period_months      = var.period_months
  server_product_id  = var.k8s_server_product_id
  agent_product_id   = var.k8s_agent_product_id
  agent_count        = var.k8s_agent_count
  k3s_version        = var.k3s_version
  k3s_sha256         = var.k3s_sha256
  public_ingress     = true
}

module "postgres" {
  source = "../postgres"

  name                      = var.name
  region                    = var.region
  contabo_region            = var.contabo_region
  image_id                  = var.image_id
  ssh_key_secret_ids        = var.ssh_key_secret_ids
  admin_cidrs               = var.admin_cidrs
  period_months             = var.period_months
  product_id                = var.database_product_id
  role                      = var.role
  writer_database_reference = var.writer_database_reference
  peer_cidrs                = var.peer_cidrs
  data_volume_gb            = var.database_volume_gb
  backup_retention_days     = var.backup_retention_days
  object_storage_id         = var.object_storage_id
  backup_object_storage_id  = var.backup_object_storage_id
  s3_signing_region         = var.s3_signing_region
  bucket_prefix             = var.bucket_prefix
}

module "network" {
  source = "../private-network"

  name           = var.name
  description    = "THYRON control plane, region ${var.region}"
  contabo_region = var.contabo_region
  instance_ids   = concat(module.kubernetes.instance_ids, module.postgres.instance_ids)
}

locals {
  writer     = var.role == "writer"
  private_ip = module.network.private_ipv4
  ip_of      = { for s in concat(module.kubernetes.servers, module.kubernetes.agents, module.postgres.servers) : s.name => lookup(local.private_ip, s.id, null) }
}
