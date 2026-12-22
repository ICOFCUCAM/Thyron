# State for the staging environment lives in the staging account's own state bucket
# (partial configuration: terraform init -backend-config=backend.hcl).
terraform {
  backend "s3" {}
}
