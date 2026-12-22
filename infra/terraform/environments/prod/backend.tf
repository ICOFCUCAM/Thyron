# State for the prod environment lives in the prod account's own state bucket
# (partial configuration: terraform init -backend-config=backend.hcl).
terraform {
  backend "s3" {}
}
