# Plane B side of the hybrid link: an interface endpoint in the customer's
# network to THYRON's control-plane service. Only Plane B workloads can open
# connections through it (outbound from Plane B). The client certificate for
# mutual TLS is issued to this Plane B and kept in the customer's secret store.

resource "aws_security_group" "this" {
  name_prefix = "${var.name}-link-"
  description = "Outbound link to the THYRON control plane, opened from Plane B only"
  vpc_id      = var.vpc_id
  tags        = var.tags

  ingress {
    description = "HTTPS (mutual TLS) from Plane B workloads to the endpoint"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = var.client_cidrs
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_endpoint" "this" {
  vpc_id              = var.vpc_id
  service_name        = var.service_name
  vpc_endpoint_type   = "Interface"
  subnet_ids          = var.subnet_ids
  security_group_ids  = [aws_security_group.this.id]
  private_dns_enabled = false
  tags                = merge(var.tags, { Name = "${var.name}-control-plane" })
}
