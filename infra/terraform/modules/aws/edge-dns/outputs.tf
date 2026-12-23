output "health_check_ids" {
  description = "Health check per origin (for the provider's health metrics, relabelled for THY-MON-29)."
  value       = { for k, c in aws_route53_health_check.origin : k => c.id }
}

output "staff_records" {
  value = [for r in aws_route53_record.staff : "${r.name} ${r.set_identifier}"]
}

output "customer_records" {
  value = [for r in aws_route53_record.customer : r.name]
}
