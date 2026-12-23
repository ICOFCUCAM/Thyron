# State for the staging environment on Contabo lives in its own state bucket
# (partial configuration: terraform init -backend-config=backend.hcl).
terraform {
  backend "s3" {}
}
