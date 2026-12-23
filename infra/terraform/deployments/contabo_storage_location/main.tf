# One per Contabo object storage location and account (Contabo allows only
# one). Apply it before the control-plane and data-plane stacks of that
# location; they take object_storage_id. See modules/contabo/README.md.
module "location" {
  source = "../../modules/contabo/storage-location"

  contabo_region           = var.contabo_region
  display_name             = var.display_name
  total_purchased_space_tb = var.total_purchased_space_tb
  auto_scaling_limit_tb    = var.auto_scaling_limit_tb
}
