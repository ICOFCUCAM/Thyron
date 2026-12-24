output "endpoint" {
  value = aws_db_instance.this.address
}

output "port" {
  value = aws_db_instance.this.port
}

output "master_user_secret_arn" {
  description = "Secrets Manager entry holding the generated migration-login password (referenced, never read by Terraform)."
  value       = try(aws_db_instance.this.master_user_secret[0].secret_arn, null)
}

output "region" {
  value = data.aws_region.primary.name
}

output "backup_region" {
  value = data.aws_region.backup.name
}

output "read_endpoints" {
  description = "Addresses of the read replicas (empty when read_replicas is 0): the host of core-api's DATABASE_READ_URL."
  value       = aws_db_instance.read[*].address
}
