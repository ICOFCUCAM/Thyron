# State for the dev environment lives in the dev account's own state bucket
# (partial configuration: terraform init -backend-config=backend.hcl).
terraform {
  backend "s3" {}
}
