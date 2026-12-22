# Example root for the Plane A side of one hybrid customer, applied by THYRON
# in the control-plane account. Copy, replace the placeholders, then:
#   terraform init -backend-config=backend.hcl && terraform plan

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = ["333333333333"]
  assume_role {
    role_arn = "arn:aws:iam::333333333333:role/thyron-terraform-deploy"
  }
}

module "plane_a" {
  source = "../"

  name                     = "thyron-hyb-example"
  control_plane_vpc_id     = "vpc-00000000000000000"
  control_plane_subnet_ids = ["subnet-00000000000000001", "subnet-00000000000000002", "subnet-00000000000000003"]
  customer_account_id      = "666666666666"
}

output "service_name" {
  value = module.plane_a.service_name
}
