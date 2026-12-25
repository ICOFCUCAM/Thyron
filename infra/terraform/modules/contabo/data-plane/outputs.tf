output "customer_key_references" {
  description = "Always empty: THYRON manages the keys on Contabo (shared cloud only)."
  value       = []
}

output "cluster_name" {
  value = module.kubernetes.cluster_name
}

output "database_endpoint" {
  value = var.database_host_name
}

output "data_subnet_cidrs" {
  description = "The database servers' private addresses, for the overlay's allow-database rule."
  value       = [for s in module.postgres.servers : "${lookup(local.private_ip, s.id, "0.0.0.0")}/32"]
}

output "redis_endpoint" {
  value = local.ip_of[module.redis.servers[0].name]
}

output "content_bucket" {
  value = module.object_storage.content_bucket
}

output "content_s3_endpoint" {
  value = module.object_storage.s3_endpoint
}

output "content_copy" {
  description = "Where the replication job copies the content bucket: another Contabo location or the second provider (D-48). No secret."
  value       = { bucket = module.object_storage.content_copy_bucket, endpoint = module.object_storage.backup_s3_endpoint }
}

output "ingress_ipv4" {
  value = module.kubernetes.ingress_ipv4
}

output "evidence_bucket" {
  value = var.evidence_store.bucket
}

output "evidence_store_settings" {
  description = "core-api settings for the object-locked evidence store, for the overlay's core-api-config and worker-config. The retention periods are the deployment's legal decision and are not set here."
  value = {
    EVIDENCE_STORE               = "s3"
    EVIDENCE_S3_BUCKET           = var.evidence_store.bucket
    EVIDENCE_S3_REGION           = var.evidence_store.region
    EVIDENCE_S3_ENDPOINT         = var.evidence_store.endpoint
    EVIDENCE_S3_FORCE_PATH_STYLE = tostring(var.evidence_store.force_path_style)
    EVIDENCE_S3_KMS_KEY_ID       = var.evidence_store.kms_key_id
  }
}

output "bootstrap_inventory" {
  description = "For infra/tools/contabo_bootstrap.py: every server's role and addresses. No secret."
  value = {
    name          = var.name
    region        = var.region
    database_role = "writer"
    upstream      = null
    k8s_servers   = [for s in module.kubernetes.servers : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    k8s_agents    = [for s in module.kubernetes.agents : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    postgres      = [for s in module.postgres.servers : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    redis         = [for s in module.redis.servers : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    volume_gb     = var.database_volume_gb
    backup_copy   = { provider = module.postgres.backup_copy_provider, location = one(module.postgres.backup_copy_regions) }
  }
}
