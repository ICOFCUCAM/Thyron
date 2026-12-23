# Example root for THYRON's edge. Placeholders only; copy, replace, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  account_id = "666666666666"
  tags       = { "thyron.io/role" = "edge", "thyron.io/managed-by" = "terraform" }
}

# DNS is global; the provider still needs an API region, here a placeholder
# for one of the control-plane regions.
provider "aws" {
  region              = "region-a"
  allowed_account_ids = [local.account_id]
  assume_role {
    role_arn = "arn:aws:iam::666666666666:role/thyron-terraform-deploy"
  }
  default_tags {
    tags = local.tags
  }
}

module "edge" {
  source = "../"

  routing = yamldecode(file("${path.module}/routing.yaml"))
  zone_id = "Z0000000000000000000"
  tags    = local.tags
}

output "staff_routes" {
  value = module.edge.staff_routes
}

output "customer_routes" {
  value = module.edge.customer_routes
}
