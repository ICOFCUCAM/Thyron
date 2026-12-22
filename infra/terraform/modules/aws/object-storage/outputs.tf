output "content_bucket" {
  value = aws_s3_bucket.primary["content"].bucket
}

output "evidence_bucket" {
  description = "Write-once (Object Lock) bucket for evidence."
  value       = aws_s3_bucket.primary["evidence"].bucket
}

output "replica_buckets" {
  value = { for k, b in aws_s3_bucket.replica : k => b.bucket }
}

output "replica_region" {
  value = data.aws_region.backup.name
}
