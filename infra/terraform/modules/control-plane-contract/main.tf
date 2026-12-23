locals {
  role            = var.region == var.writer_region ? "writer" : "replica"
  replica_regions = [for r in var.control_plane_regions : r if r != var.writer_region]
}

# Recorded so that a plan shows the placement it checked.
resource "terraform_data" "contract" {
  input = {
    region                = var.region
    role                  = local.role
    writer_region         = var.writer_region
    control_plane_regions = var.control_plane_regions
  }
}
