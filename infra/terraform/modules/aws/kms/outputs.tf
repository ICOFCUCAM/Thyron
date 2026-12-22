output "key_arn" {
  description = "Key for data in the primary region."
  value = {
    vendor_managed    = try(aws_kms_key.primary[0].arn, null)
    customer_imported = try(aws_kms_external_key.primary[0].arn, null)
    customer_provided = var.customer_key_arn
  }[var.key_mode]
}

output "backup_key_arn" {
  description = "Key for backups and replicas in the backup region."
  value = {
    vendor_managed    = try(aws_kms_replica_key.backup[0].arn, null)
    customer_imported = try(aws_kms_replica_external_key.backup[0].arn, null)
    customer_provided = var.customer_backup_key_arn
  }[var.key_mode]
}

output "customer_managed" {
  description = "The customer controls the key material or the key itself."
  value       = var.key_mode != "vendor_managed"
}

output "customer_key_references" {
  description = "Customer-managed key ARNs (primary and backup region), for the deployment contract. Empty when THYRON manages the keys; the list length is known at plan time."
  value = var.key_mode == "vendor_managed" ? [] : (
    var.key_mode == "customer_imported"
    ? [aws_kms_external_key.primary[0].arn, aws_kms_replica_external_key.backup[0].arn]
    : [var.customer_key_arn, var.customer_backup_key_arn]
  )
}
