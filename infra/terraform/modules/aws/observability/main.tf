# Destinations for the in-cluster OpenTelemetry collector (spec 05 section 1.1,
# spec 23 section 3): CloudWatch log groups, an Amazon Managed Service for
# Prometheus workspace for metrics, and an alert topic for the on-call route.
# All are in the deployment's own region and encrypted with its key.

resource "aws_cloudwatch_log_group" "this" {
  for_each          = toset(["application", "workers", "migrations", "security"])
  name              = "/thyron/${var.name}/${each.value}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
  tags              = var.tags
}

resource "aws_prometheus_workspace" "this" {
  alias       = var.name
  kms_key_arn = var.kms_key_arn
  tags        = var.tags
}

resource "aws_sns_topic" "alerts" {
  name              = "${var.name}-alerts"
  kms_master_key_id = var.kms_key_arn
  tags              = var.tags
}

resource "aws_sns_topic_subscription" "alerts" {
  for_each  = { for i, s in var.alert_subscriptions : tostring(i) => s }
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = each.value.protocol
  endpoint  = each.value.endpoint
}
