# One HTTPS health check per origin, on the API's /health/ready.
resource "aws_route53_health_check" "origin" {
  for_each          = var.health_checks
  type              = "HTTPS"
  fqdn              = each.value.host
  port              = each.value.port
  resource_path     = each.value.path
  request_interval  = each.value.interval_seconds
  failure_threshold = each.value.failure_threshold
  enable_sni        = true
  measure_latency   = true
  tags = merge(var.tags, {
    Name                  = each.key
    "thyron.io/plane"     = each.value.plane
    "thyron.io/region"    = each.value.region
    "thyron.io/edge-role" = "origin-health"
  })
}

# Staff: one answer per control-plane region; a region whose health check
# fails is left out of the answer. With staff_routing "latency" staff reach
# the nearest healthy region (the region codes must then be AWS region
# names); with "weighted" any healthy region, equally.
resource "aws_route53_record" "staff" {
  for_each        = { for r in var.staff_routes : "${r.hostname}|${r.region}" => r }
  zone_id         = var.zone_id
  name            = each.value.hostname
  type            = "CNAME"
  ttl             = var.staff_ttl
  records         = [each.value.origin]
  set_identifier  = each.value.region
  health_check_id = aws_route53_health_check.origin[each.value.health_check].id

  dynamic "latency_routing_policy" {
    for_each = var.staff_routing == "latency" ? [1] : []
    content {
      region = each.value.region
    }
  }

  dynamic "weighted_routing_policy" {
    for_each = var.staff_routing == "weighted" ? [1] : []
    content {
      weight = 1
    }
  }
}

# Customers: one plain record per host name, to the home data plane only. No
# routing policy and no health check on the record, so DNS never answers with
# another region's data plane; the health check above only feeds monitoring.
resource "aws_route53_record" "customer" {
  for_each = { for r in var.customer_routes : r.hostname => r }
  zone_id  = var.zone_id
  name     = each.value.hostname
  type     = "CNAME"
  ttl      = var.customer_ttl
  records  = [each.value.origin]
}
