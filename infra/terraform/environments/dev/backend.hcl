# Placeholders: one state bucket and lock table per account, never shared between environments.
bucket         = "thyron-tfstate-dev-111111111111"
key            = "environments/dev/shared_cloud.tfstate"
region         = "us-east-1"
dynamodb_table = "thyron-tfstate-lock-dev"
encrypt        = true
