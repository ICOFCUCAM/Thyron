# Plane A side of the hybrid link: an AWS PrivateLink endpoint service in front
# of the control-plane gateway. PrivateLink carries connections in one
# direction only, from the consumer (Plane B) to this service, so Plane A has
# no network path into the customer's environment.
#
# The load balancer passes TLS through unchanged (TCP listener): the gateway
# behind it terminates mutual TLS and admits only client certificates issued
# by THYRON's private CA to this customer's Plane B.

resource "aws_lb" "this" {
  name                             = substr("${var.name}-link", 0, 32)
  internal                         = true
  load_balancer_type               = "network"
  subnets                          = var.subnet_ids
  enable_cross_zone_load_balancing = true
  enable_deletion_protection       = true
  tags                             = var.tags
}

resource "aws_lb_target_group" "gateway" {
  name        = substr("${var.name}-gw", 0, 32)
  port        = var.target_port
  protocol    = "TCP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  tags        = var.tags

  health_check {
    protocol = "TCP"
  }
}

resource "aws_lb_listener" "tls_passthrough" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.gateway.arn
  }
}

resource "aws_vpc_endpoint_service" "this" {
  acceptance_required        = true
  network_load_balancer_arns = [aws_lb.this.arn]
  allowed_principals         = var.allowed_principal_arns
  tags                       = merge(var.tags, { Name = "${var.name}-link" })
}
