terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }
  # Partial configuration: one state per control-plane region, in THYRON's control-plane account.
  backend "s3" {}
}
