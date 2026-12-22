# One multi-Region key per deployment, with a replica in the backup region so
# that database backups and storage replicas are encrypted under the same key
# family without the key leaving the provider's key service.

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  create   = var.key_mode != "customer_provided"
  imported = var.key_mode == "customer_imported"
  root     = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"
}

data "aws_iam_policy_document" "key" {
  count = local.create ? 1 : 0

  # Account-level grants let IAM policies in this account authorise use of the
  # key; service integrations (RDS, S3, EKS, logs) are authorised through them.
  statement {
    sid       = "AccountRoot"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = [local.root]
    }
  }

  dynamic "statement" {
    for_each = length(var.key_administrator_arns) > 0 ? [1] : []
    content {
      sid = "KeyAdministration"
      actions = [
        "kms:Create*", "kms:Describe*", "kms:Enable*", "kms:List*", "kms:Put*", "kms:Update*",
        "kms:Revoke*", "kms:Disable*", "kms:Get*", "kms:Delete*", "kms:TagResource", "kms:UntagResource",
        "kms:ScheduleKeyDeletion", "kms:CancelKeyDeletion", "kms:ImportKeyMaterial", "kms:DeleteImportedKeyMaterial",
      ]
      resources = ["*"]
      principals {
        type        = "AWS"
        identifiers = var.key_administrator_arns
      }
    }
  }

  statement {
    sid       = "CloudWatchLogs"
    actions   = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.amazonaws.com"]
    }
  }
}

resource "aws_kms_key" "primary" {
  count                   = var.key_mode == "vendor_managed" ? 1 : 0
  description             = "${var.name} data encryption key"
  multi_region            = true
  enable_key_rotation     = true
  deletion_window_in_days = var.deletion_window_in_days
  policy                  = data.aws_iam_policy_document.key[0].json
  tags                    = var.tags
}

resource "aws_kms_replica_key" "backup" {
  count                   = var.key_mode == "vendor_managed" ? 1 : 0
  provider                = aws.backup
  description             = "${var.name} data encryption key (backup region replica)"
  primary_key_arn         = aws_kms_key.primary[0].arn
  deletion_window_in_days = var.deletion_window_in_days
  policy                  = data.aws_iam_policy_document.key[0].json
  tags                    = var.tags
}

# Customer-imported (BYOK): no key material is passed through Terraform. The
# key stays in PendingImport until the customer imports its material, and
# nothing that depends on it can be created before then.
resource "aws_kms_external_key" "primary" {
  count                   = local.imported ? 1 : 0
  description             = "${var.name} data encryption key (customer key material)"
  multi_region            = true
  deletion_window_in_days = var.deletion_window_in_days
  policy                  = data.aws_iam_policy_document.key[0].json
  tags                    = var.tags
}

resource "aws_kms_replica_external_key" "backup" {
  count                   = local.imported ? 1 : 0
  provider                = aws.backup
  description             = "${var.name} data encryption key (customer key material, backup region replica)"
  primary_key_arn         = aws_kms_external_key.primary[0].arn
  deletion_window_in_days = var.deletion_window_in_days
  policy                  = data.aws_iam_policy_document.key[0].json
  tags                    = var.tags
}

resource "aws_kms_alias" "primary" {
  count         = local.create ? 1 : 0
  name          = "alias/${var.name}-data"
  target_key_id = local.imported ? aws_kms_external_key.primary[0].key_id : aws_kms_key.primary[0].key_id
}

resource "aws_kms_alias" "backup" {
  count         = local.create ? 1 : 0
  provider      = aws.backup
  name          = "alias/${var.name}-data"
  target_key_id = local.imported ? aws_kms_replica_external_key.backup[0].key_id : aws_kms_replica_key.backup[0].key_id
}
