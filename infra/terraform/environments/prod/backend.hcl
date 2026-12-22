# Placeholders: one state bucket and lock table per account, never shared between environments.
bucket         = "thyron-tfstate-prod-333333333333"
key            = "environments/prod/shared_cloud.tfstate"
region         = "us-east-1"
dynamodb_table = "thyron-tfstate-lock-prod"
encrypt        = true
