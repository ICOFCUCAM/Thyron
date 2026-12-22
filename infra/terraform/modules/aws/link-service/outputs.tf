output "service_name" {
  description = "Give this to the customer's Plane B stack (link-endpoint module)."
  value       = aws_vpc_endpoint_service.this.service_name
}

output "gateway_target_group_arn" {
  description = "Register the control-plane gateway pods here (for example with the AWS Load Balancer Controller's TargetGroupBinding)."
  value       = aws_lb_target_group.gateway.arn
}
