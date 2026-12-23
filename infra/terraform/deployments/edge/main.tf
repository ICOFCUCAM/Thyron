# THYRON's edge and DNS routing (M16): staff to a healthy control-plane
# region, customers to their home region's data plane. Design:
# docs/architecture/edge-and-dns-routing.md.

module "contract" {
  source = "../../modules/edge-contract"

  control_plane_regions = var.routing.control_plane_regions
  staff                 = var.routing.staff
  data_planes           = var.routing.data_planes
  health_check          = var.routing.health_check
  misdirected_requests  = var.routing.misdirected_requests
}

# Provider implementation (AWS reference: Route 53).
module "dns" {
  source = "../../modules/aws/edge-dns"

  zone_id         = var.zone_id
  staff_routing   = var.staff_routing
  health_checks   = module.contract.health_checks
  staff_routes    = module.contract.staff_routes
  customer_routes = module.contract.customer_routes
  tags            = var.tags
}
