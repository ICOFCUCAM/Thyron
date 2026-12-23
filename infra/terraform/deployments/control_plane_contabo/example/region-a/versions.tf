terraform {
  required_version = ">= 1.9.0"
  required_providers {
    contabo = {
      source  = "contabo/contabo"
      version = "~> 0.1.44"
    }
  }
  # Partial configuration (backend.hcl): state on S3-compatible object storage
  # of THYRON's control-plane account, one state per region.
  backend "s3" {}
}
