terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }
  # Partial configuration: each country's data plane keeps its state in its
  # own account, in its own data region (backend.hcl.example).
  backend "s3" {}
}
