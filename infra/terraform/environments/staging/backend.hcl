# Placeholders: one state bucket and lock table per account, never shared between environments.
bucket         = "thyron-tfstate-staging-222222222222"
key            = "environments/staging/shared_cloud.tfstate"
region         = "us-east-1"
dynamodb_table = "thyron-tfstate-lock-staging"
encrypt        = true
