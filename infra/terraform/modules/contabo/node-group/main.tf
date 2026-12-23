# Servers of one role. cloud-init installs and hardens them; nothing secret is
# in user data (it is kept in Terraform state and by Contabo): join tokens,
# passwords, keys and certificates' private keys are delivered afterwards over
# SSH by infra/tools/contabo_bootstrap.py, on stdin.

locals {
  base_packages = ["nftables", "unattended-upgrades", "chrony", "curl", "jq", "ca-certificates"]
  base_files = [
    { path = "/etc/ssh/sshd_config.d/10-thyron.conf", permissions = "0644", content = file("${path.module}/../templates/sshd.conf") },
    { path = "/usr/local/sbin/thyron-firewall", permissions = "0755", content = file("${path.module}/../templates/thyron-firewall.sh") },
    { path = "/etc/systemd/system/thyron-firewall.service", permissions = "0644", content = file("${path.module}/../templates/thyron-firewall.service") },
    { path = "/etc/apt/apt.conf.d/52thyron-upgrades", permissions = "0644", content = file("${path.module}/../templates/52thyron-upgrades") },
  ]
  names = [for i in range(var.server_count) : format("%s-%d", var.name, i)]

  node_json = [for i, n in local.names : jsonencode(merge(var.node_settings, {
    node_name         = n
    index             = tostring(i)
    role              = var.role
    region            = var.region
    admin_cidrs       = var.admin_cidrs
    public_tcp_ports  = var.public_tcp_ports
    peer_cidrs        = var.peer_cidrs
    peer_tcp_ports    = var.peer_tcp_ports
    private_tcp_ports = var.private_tcp_ports
    private_udp_ports = var.private_udp_ports
  }))]

  user_data = [for i, n in local.names : "#cloud-config\n${yamlencode({
    hostname        = n
    package_update  = true
    package_upgrade = true
    packages        = concat(local.base_packages, var.packages)
    ssh_pwauth      = false
    write_files = concat(
      [{ path = "/etc/thyron/node.json", permissions = "0644", content = local.node_json[i] }],
      local.base_files,
      var.files,
    )
    runcmd = concat([
      ["systemctl", "daemon-reload"],
      ["systemctl", "enable", "--now", "nftables.service", "thyron-firewall.service"],
      ["systemctl", "restart", "ssh"],
    ], var.runcmd)
  })}"]
}

resource "contabo_instance" "this" {
  count        = var.server_count
  display_name = local.names[count.index]
  region       = var.contabo_region
  product_id   = var.product_id
  image_id     = var.image_id
  ssh_keys     = var.ssh_key_secret_ids
  default_user = "admin"
  period       = var.period_months
  user_data    = local.user_data[count.index]

  lifecycle {
    # Contabo reinstalls a server (erasing its disk) when its image, keys,
    # default user or user data change. Such a change is never applied in
    # place: a server is replaced deliberately, one at a time
    # (docs/runbooks/contabo/server-replacement.md: terraform apply -replace=...).
    ignore_changes = [image_id, ssh_keys, default_user, user_data, root_password]
  }
}

# Contabo's firewall on the public interface: SSH from the administrators,
# the group's public ports from anyone, peer ports from the peers. Anything
# else is refused (no rule accepts it).
resource "contabo_firewall" "this" {
  name         = var.name
  description  = "THYRON ${var.role} servers of ${var.region}"
  status       = "active"
  instance_ids = [for i in contabo_instance.this : tonumber(i.id)]

  rules {
    inbound {
      protocol   = "tcp"
      action     = "accept"
      status     = "active"
      dest_ports = ["22"]
      src_cidr {
        ipv4 = var.admin_cidrs
      }
    }
    dynamic "inbound" {
      for_each = length(var.public_tcp_ports) > 0 ? [1] : []
      content {
        protocol   = "tcp"
        action     = "accept"
        status     = "active"
        dest_ports = [for p in var.public_tcp_ports : tostring(p)]
        src_cidr {
          ipv4 = ["0.0.0.0/0"]
        }
      }
    }
    dynamic "inbound" {
      for_each = length(var.peer_cidrs) > 0 && length(var.peer_tcp_ports) > 0 ? [1] : []
      content {
        protocol   = "tcp"
        action     = "accept"
        status     = "active"
        dest_ports = [for p in var.peer_tcp_ports : tostring(p)]
        src_cidr {
          ipv4 = var.peer_cidrs
        }
      }
    }
  }
}
