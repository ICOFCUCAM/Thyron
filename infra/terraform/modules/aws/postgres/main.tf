data "aws_region" "primary" {}

data "aws_region" "backup" {
  provider = aws.backup
}

resource "aws_db_subnet_group" "this" {
  name       = var.identifier
  subnet_ids = var.data_subnet_ids
  tags       = var.tags
}

resource "aws_security_group" "this" {
  name_prefix = "${var.identifier}-pg-"
  description = "PostgreSQL, from the application cluster only"
  vpc_id      = var.vpc_id
  tags        = var.tags

  ingress {
    description     = "PostgreSQL from the application cluster"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = var.client_security_group_ids
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_parameter_group" "this" {
  name_prefix = "${var.identifier}-pg16-"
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
    # Statements are not logged: they may carry personal data.
    name  = "log_min_duration_statement"
    value = "-1"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_instance" "this" {
  identifier     = var.identifier
  engine         = "postgres"
  engine_version = var.engine_version
  instance_class = var.instance_class
  db_name        = var.database_name

  username                      = var.master_username
  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.kms_key_arn

  multi_az               = var.high_availability
  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.this.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.this.name
  ca_cert_identifier     = "rds-ca-rsa2048-g1"

  storage_type          = "gp3"
  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb
  storage_encrypted     = true
  kms_key_id            = var.kms_key_arn

  iam_database_authentication_enabled = true
  backup_retention_period             = var.backup_retention_days
  backup_window                       = "02:00-03:00"
  maintenance_window                  = "sun:03:30-sun:04:30"
  copy_tags_to_snapshot               = true
  delete_automated_backups            = false
  deletion_protection                 = var.deletion_protection
  skip_final_snapshot                 = false
  final_snapshot_identifier           = "${var.identifier}-final"
  auto_minor_version_upgrade          = true

  performance_insights_enabled    = true
  performance_insights_kms_key_id = var.kms_key_arn
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]

  tags = var.tags

  lifecycle {
    precondition {
      condition     = data.aws_region.backup.name != data.aws_region.primary.name
      error_message = "the backup provider must be in a different region from the database."
    }
    precondition {
      condition     = contains(var.allowed_backup_locations, data.aws_region.backup.name)
      error_message = "the backup region is not one of the deployment's allowed backup locations."
    }
  }
}

# Point-in-time recovery from the backup region: automated backups and
# transaction logs are replicated there, encrypted with the backup-region key.
resource "aws_db_instance_automated_backups_replication" "this" {
  provider               = aws.backup
  source_db_instance_arn = aws_db_instance.this.arn
  kms_key_id             = var.backup_kms_key_arn
  retention_period       = var.backup_retention_days
}

# Read replicas (M22, off by default): asynchronous copies in the primary's region, encrypted
# with the same key, for the read-only dashboard queries (core-api ReadDbService, which falls
# back to the primary when a replica is unreachable or behind). Same parameters (TLS only, no
# statement logging); never a failover target (the Multi-AZ standby is), so not protected.
resource "aws_db_instance" "read" {
  count               = var.read_replicas
  identifier          = "${var.identifier}-read-${count.index + 1}"
  replicate_source_db = aws_db_instance.this.identifier
  instance_class      = coalesce(var.read_replica_instance_class, var.instance_class)

  vpc_security_group_ids = [aws_security_group.this.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.this.name
  ca_cert_identifier     = "rds-ca-rsa2048-g1"
  storage_type           = "gp3"
  storage_encrypted      = true
  kms_key_id             = var.kms_key_arn

  iam_database_authentication_enabled = true
  backup_retention_period             = 0
  skip_final_snapshot                 = true
  deletion_protection                 = false
  auto_minor_version_upgrade          = true
  performance_insights_enabled        = true
  performance_insights_kms_key_id     = var.kms_key_arn

  tags = merge(var.tags, { "thyron:role" = "read-replica" })
}
