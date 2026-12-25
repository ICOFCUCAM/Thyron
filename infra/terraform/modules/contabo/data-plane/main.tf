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
  public_ingress     = var.public_ingress
}

# A data plane's database is always the writer of its own region: it takes
# no part in the control plane's cross-region replication.
module "postgres" {
  source = "../postgres"

  name                     = var.name
  region                   = var.region
  contabo_region           = var.contabo_region
  image_id                 = var.image_id
  ssh_key_secret_ids       = var.ssh_key_secret_ids
  admin_cidrs              = var.admin_cidrs
  period_months            = var.period_months
  product_id               = var.database_product_id
  role                     = "writer"
  data_volume_gb           = var.database_volume_gb
  backup_retention_days    = var.backup_retention_days
  object_storage_id        = var.object_storage_id
  backup_object_storage_id = var.backup_object_storage_id
  backup_copy_target       = var.backup_copy_target
  s3_signing_region        = var.s3_signing_region
  bucket_prefix            = var.bucket_prefix
}

module "redis" {
  source = "../redis"

  name               = var.name
  region             = var.region
  contabo_region     = var.contabo_region
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  admin_cidrs        = var.admin_cidrs
  period_months      = var.period_months
  product_id         = var.redis_product_id
}

module "object_storage" {
  source = "../object-storage"

  bucket_prefix            = var.bucket_prefix
  object_storage_id        = var.object_storage_id
  backup_object_storage_id = var.backup_object_storage_id
  backup_copy_target       = var.backup_copy_target
}

module "network" {
  source = "../private-network"

  name           = var.name
  description    = "THYRON data plane ${var.name}"
  contabo_region = var.contabo_region
  instance_ids   = concat(module.kubernetes.instance_ids, module.postgres.instance_ids, module.redis.instance_ids)
}

locals {
  private_ip = module.network.private_ipv4
  ip_of      = { for s in concat(module.kubernetes.servers, module.kubernetes.agents, module.postgres.servers, module.redis.servers) : s.name => lookup(local.private_ip, s.id, null) }
}
