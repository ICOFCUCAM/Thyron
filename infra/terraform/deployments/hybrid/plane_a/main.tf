# Technical mode: hybrid, Plane A side (THYRON control plane account).
#
# This stack holds no customer data: no database, object storage or queue.
# It publishes one PrivateLink service that only the customer's Plane B
# account may connect to. Plane B opens the connection (outbound from the
# customer side) and authenticates with a client certificate (mutual TLS).
# The deployment registration is exported by the Plane B stack.

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

resource "terraform_data" "separation" {
  input = var.customer_account_id

  lifecycle {
    precondition {
      condition     = data.aws_caller_identity.current.account_id != var.customer_account_id
      error_message = "Plane A and Plane B are in different accounts: Plane A is THYRON's, Plane B is the customer's."
    }
  }
}

module "link_service" {
  source                 = "../../../modules/aws/link-service"
  name                   = var.name
  vpc_id                 = var.control_plane_vpc_id
  subnet_ids             = var.control_plane_subnet_ids
  allowed_principal_arns = ["arn:${data.aws_partition.current.partition}:iam::${var.customer_account_id}:root"]
  tags                   = merge(var.tags, { "thyron.io/technical-mode" = "hybrid", "thyron.io/plane" = "a" })
}
