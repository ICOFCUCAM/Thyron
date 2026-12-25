terraform {
  required_version = ">= 1.9.0"
  required_providers {
    # Hetzner documents its Object Storage buckets through the MinIO provider
    # (docs.hetzner.com/storage/object-storage, "Creating a bucket via MinIO
    # Terraform Provider"); the hcloud provider has no bucket resource.
    minio = {
      source  = "aminueza/minio"
      version = "~> 3.0"
    }
  }
}
