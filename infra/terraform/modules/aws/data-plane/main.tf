# One complete THYRON data plane in one AWS account and region, with backups
# and replicas in the backup region: keys, segmented network, Kubernetes,
# PostgreSQL, object storage, Redis and observability destinations.

module "kms" {
  source = "../kms"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }
  name                    = var.name
  key_mode                = var.key_mode
  customer_key_arn        = var.customer_key_arn
  customer_backup_key_arn = var.customer_backup_key_arn
  key_administrator_arns  = var.key_administrator_arns
  tags                    = var.tags
}

module "network" {
  source               = "../network"
  name                 = var.name
  cluster_name         = var.name
  cidr_block           = var.cidr_block
  public_ingress       = var.public_ingress
  app_egress           = var.app_egress
  flow_log_kms_key_arn = module.kms.key_arn
  tags                 = var.tags
}

module "kubernetes" {
  source                  = "../kubernetes"
  cluster_name            = var.name
  kubernetes_version      = var.kubernetes_version
  vpc_id                  = module.network.vpc_id
  subnet_ids              = module.network.app_subnet_ids
  endpoint_public_access  = var.endpoint_public_access
  public_access_cidrs     = var.public_access_cidrs
  secrets_kms_key_arn     = module.kms.key_arn
  log_kms_key_arn         = module.kms.key_arn
  cluster_admin_role_arns = var.cluster_admin_role_arns
  node_instance_types     = var.node_instance_types
  node_min_size           = var.node_min_size
  node_desired_size       = var.node_min_size
  node_max_size           = var.node_max_size
  tags                    = var.tags
}

module "postgres" {
  source = "../postgres"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }
  identifier                = var.name
  vpc_id                    = module.network.vpc_id
  data_subnet_ids           = module.network.data_subnet_ids
  client_security_group_ids = [module.kubernetes.cluster_security_group_id]
  kms_key_arn               = module.kms.key_arn
  backup_kms_key_arn        = module.kms.backup_key_arn
  allowed_backup_locations  = var.backup_locations
  high_availability         = var.high_availability
  instance_class            = var.database_instance_class
  backup_retention_days     = var.backup_retention_days
  read_replicas             = var.database_read_replicas
  tags                      = var.tags
}

module "object_storage" {
  source = "../object-storage"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }
  name                     = var.bucket_prefix
  kms_key_arn              = module.kms.key_arn
  backup_kms_key_arn       = module.kms.backup_key_arn
  allowed_backup_locations = var.backup_locations
  evidence_retention_days  = var.evidence_retention_days
  tags                     = var.tags
}

module "redis" {
  source                    = "../redis"
  name                      = var.name
  vpc_id                    = module.network.vpc_id
  data_subnet_ids           = module.network.data_subnet_ids
  client_security_group_ids = [module.kubernetes.cluster_security_group_id]
  kms_key_arn               = module.kms.key_arn
  node_type                 = var.redis_node_type
  replicas                  = var.high_availability ? 2 : 1
  tags                      = var.tags
}

module "observability" {
  source              = "../observability"
  name                = var.name
  kms_key_arn         = module.kms.key_arn
  alert_subscriptions = var.alert_subscriptions
  tags                = var.tags
}
