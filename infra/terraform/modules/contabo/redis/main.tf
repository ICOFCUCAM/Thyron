# Redis on two Contabo servers (Contabo offers no managed cache): a primary
# and a replica, TLS only, on the private network. Password and certificates
# are delivered by infra/tools/contabo_bootstrap.py.
module "servers" {
  source = "../node-group"

  name               = "${var.name}-redis"
  role               = "redis"
  server_count       = 2
  region             = var.region
  contabo_region     = var.contabo_region
  product_id         = var.product_id
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  period_months      = var.period_months
  admin_cidrs        = var.admin_cidrs
  private_tcp_ports  = [6379]
  packages           = ["redis-server"]
  files = [
    { path = "/usr/local/sbin/thyron-redis", permissions = "0750", content = file("${path.module}/../templates/thyron-redis.sh") },
  ]
  runcmd = [["systemctl", "stop", "redis-server"]]
}
