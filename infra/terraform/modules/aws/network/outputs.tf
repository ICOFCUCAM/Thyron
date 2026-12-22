output "vpc_id" {
  value = aws_vpc.this.id
}

output "region" {
  value = data.aws_region.current.name
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "app_subnet_ids" {
  value = aws_subnet.app[*].id
}

output "app_subnet_cidrs" {
  value = local.app_cidrs
}

output "data_subnet_ids" {
  value = aws_subnet.data[*].id
}

output "data_subnet_cidrs" {
  value = local.data_cidrs
}

output "data_route_table_id" {
  description = "Holds the local route only."
  value       = aws_route_table.data.id
}
