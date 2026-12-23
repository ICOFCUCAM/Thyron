# Placeholders. State in an S3-compatible bucket (e.g. Contabo object storage
# in another location than this region's servers), one key per region.
# Locking: Terraform 1.10 or later with use_lockfile = true, which needs
# conditional writes (If-None-Match) from the store; check them with
# infra/tools/check_object_lock.py --only conditional-write. Without locking,
# only one operator applies at a time (docs/runbooks/contabo/README.md).
bucket                      = "thyron-tfstate-contabo-staging"
key                         = "environments/contabo-staging/shared_cloud.tfstate"
region                      = "REPLACE-s3-signing-region"
endpoints                   = { s3 = "https://state-storage.example.invalid" }
use_path_style              = true
skip_credentials_validation = true
skip_region_validation      = true
skip_requesting_account_id  = true
skip_metadata_api_check     = true
skip_s3_checksum            = true
# use_lockfile              = true   # Terraform 1.10+
