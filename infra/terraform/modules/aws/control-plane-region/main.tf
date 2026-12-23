# One region of THYRON's global control plane on AWS: a key, a segmented
# network, a Kubernetes cluster for the stateless API and staff console, and
# the database of the global registries, as the writer or as a cross-region
# read replica of it. It holds no tenant data, so it has no object storage,
# no evidence bucket and no Redis.

locals {
  writer = var.role == "writer"
}

# The calling stack checks that the providers are in var.region and
# var.backup_region (deployments/control_plane).
resource "terraform_data" "placement" {
  input = {
    region = var.region
    backup = var.backup_region
    role   = var.role
  }

  lifecycle {
    precondition {
      condition     = local.writer == (var.writer_database_reference == null)
      error_message = "a replica needs the writer's ARN; the writer has none."
    }
  }
}

module "kms" {
  source = "../kms"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }
  name                   = var.name
  key_mode               = "vendor_managed"
  key_administrator_arns = var.key_administrator_arns
  tags                   = var.tags
}

module "network" {
  source               = "../network"
  name                 = var.name
  cluster_name         = var.name
  cidr_block           = var.cidr_block
  public_ingress       = var.public_ingress
  app_egress           = "nat"
  flow_log_kms_key_arn = module.kms.key_arn
  tags                 = var.tags
}

module "kubernetes" {
  source                  = "../kubernetes"
  cluster_name            = var.name
  kubernetes_version      = var.kubernetes_version
  vpc_id                  = module.network.vpc_id
  subnet_ids              = module.network.app_subnet_ids
  endpoint_public_access  = false
  secrets_kms_key_arn     = module.kms.key_arn
  log_kms_key_arn         = module.kms.key_arn
  cluster_admin_role_arns = var.cluster_admin_role_arns
  node_instance_types     = var.node_instance_types
  node_min_size           = var.node_min_size
  node_desired_size       = var.node_min_size
  node_max_size           = var.node_max_size
  tags                    = var.tags
}

module "observability" {
  source              = "../observability"
  name                = var.name
  kms_key_arn         = module.kms.key_arn
  alert_subscriptions = var.alert_subscriptions
  tags                = var.tags
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = module.network.data_subnet_ids
  tags       = var.tags
}

resource "aws_security_group" "database" {
  name_prefix = "${var.name}-pg-"
  description = "PostgreSQL, from this region's control-plane cluster only"
  vpc_id      = module.network.vpc_id
  tags        = var.tags

  ingress {
    description     = "PostgreSQL from the control-plane cluster"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [module.kubernetes.cluster_security_group_id]
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_parameter_group" "this" {
  name_prefix = "${var.name}-pg16-"
  family      = "postgres16"
  tags        = var.tags

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "ssl_min_protocol_version"
    value = "TLSv1.2"
  }
  parameter {
    name  = "log_connections"
    value = "1"
  }
  parameter {
    name  = "log_disconnections"
    value = "1"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "-1"
  }

  lifecycle {
    create_before_destroy = true
  }
}

# The global registries' database. In the writer region it is the writer; in
# every other region it is a cross-region read replica of the writer
# (replicate_source_db), encrypted with this region's key. Promotion
# (infra/tools/control_plane_failover.py) turns a replica into the writer;
# Terraform then follows when writer_region names the promoted region, since
# removing replicate_source_db promotes in place. A former writer that comes
# back is rebuilt as a replica (terraform apply -replace), never merged.
resource "aws_db_instance" "control_plane" {
  identifier     = var.name
  engine         = local.writer ? "postgres" : null
  engine_version = local.writer ? var.engine_version : null
  instance_class = var.database_instance_class
  db_name        = local.writer ? "thyron" : null

  replicate_source_db = local.writer ? null : var.writer_database_reference

  username                      = local.writer ? "thyron_migrator" : null
  manage_master_user_password   = local.writer ? true : null
  master_user_secret_kms_key_id = local.writer ? module.kms.key_arn : null

  multi_az               = true
  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.this.name
  ca_cert_identifier     = "rds-ca-rsa2048-g1"

  storage_type          = "gp3"
  allocated_storage     = local.writer ? var.allocated_storage_gb : null
  max_allocated_storage = var.allocated_storage_gb * 5
  storage_encrypted     = true
  kms_key_id            = module.kms.key_arn

  iam_database_authentication_enabled = true
  backup_retention_period             = var.backup_retention_days
  backup_window                       = "02:00-03:00"
  maintenance_window                  = "sun:03:30-sun:04:30"
  copy_tags_to_snapshot               = true
  delete_automated_backups            = false
  deletion_protection                 = var.deletion_protection
  skip_final_snapshot                 = false
  final_snapshot_identifier           = "${var.name}-final"
  auto_minor_version_upgrade          = true

  performance_insights_enabled    = true
  performance_insights_kms_key_id = module.kms.key_arn
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]

  tags = merge(var.tags, { "thyron.io/control-plane-database-role" = var.role })

  lifecycle {
    # Set when the writer was created; a promoted replica keeps the values it
    # replicated, and changing them would rebuild the database.
    ignore_changes = [username, db_name, engine, engine_version, allocated_storage, manage_master_user_password, master_user_secret_kms_key_id]
  }

  depends_on = [terraform_data.placement]
}

# The writer's point-in-time recovery copied to another control-plane region.
resource "aws_db_instance_automated_backups_replication" "writer" {
  count                  = local.writer ? 1 : 0
  provider               = aws.backup
  source_db_instance_arn = aws_db_instance.control_plane.arn
  kms_key_id             = module.kms.backup_key_arn
  retention_period       = var.backup_retention_days
}
