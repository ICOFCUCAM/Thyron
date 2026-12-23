# One private network per stack. Contabo isolates it from other customers'
# networks; inside it, the host firewalls limit which server reaches which
# port (the database tier accepts only its port, TLS and SCRAM).
resource "contabo_private_network" "this" {
  name         = var.name
  description  = var.description
  region       = var.contabo_region
  instance_ids = var.instance_ids
}

locals {
  private_ipv4 = {
    for i in contabo_private_network.this.instances :
    tostring(i.instance_id) => try(i.private_ip_config[0].v4[0].ip, null)
  }
}
