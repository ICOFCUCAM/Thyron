# Placeholders only: no country has been chosen. XX is a user-assigned ISO
# 3166 code, and the region names stand for the provider regions the
# country's jurisdiction profile allows. Copy to <country>.tfvars and replace
# every value; the deployment contract refuses what the profile does not allow.
country_code    = "XX"
deployment_code = "xx-shared-1"

data_region   = "data-region-1"
backup_region = "backup-region-1"

allowed_data_locations          = ["data-region-1"]
allowed_processing_locations    = ["data-region-1"]
allowed_backup_locations        = ["backup-region-1"]
allowed_access_locations        = ["xx"]
access_locations                = ["xx"]
allowed_ai_processing_locations = []
ai_processing_locations         = []

account_id      = "777777777777"
deploy_role_arn = "arn:aws:iam::777777777777:role/thyron-terraform-deploy"
name            = "thyron-xx-shared-1"
bucket_prefix   = "thyron-xx-shared-1-777777777777"
cidr_block      = "10.70.0.0/16"
