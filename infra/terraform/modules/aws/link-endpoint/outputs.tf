output "endpoint_dns_name" {
  description = "Address Plane B workloads use for the control plane."
  value       = aws_vpc_endpoint.this.dns_entry[0].dns_name
}

output "endpoint_id" {
  description = "THYRON accepts this endpoint connection on the Plane A side."
  value       = aws_vpc_endpoint.this.id
}
