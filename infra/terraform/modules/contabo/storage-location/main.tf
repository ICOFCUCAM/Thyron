# Contabo object storage in one location. Contabo allows one per location per
# account, so it is its own stack (deployments/contabo_storage_location) and
# every stack in that location uses it by id. Buckets are made by the stacks
# that own them; this API is not the S3 API, and the S3 keys come from
# Contabo's user management, never from Terraform.
resource "contabo_object_storage" "this" {
  region                   = var.contabo_region
  display_name             = var.display_name
  total_purchased_space_tb = var.total_purchased_space_tb

  dynamic "auto_scaling" {
    for_each = var.auto_scaling_limit_tb == null ? [] : [var.auto_scaling_limit_tb]
    content {
      state         = "enabled"
      size_limit_tb = auto_scaling.value
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}
