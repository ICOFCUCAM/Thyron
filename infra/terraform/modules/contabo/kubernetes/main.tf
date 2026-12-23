locals {
  t = "${path.module}/../templates"
  common_files = [
    { path = "/etc/sysctl.d/90-kubelet.conf", permissions = "0644", content = file("${local.t}/90-kubelet.conf") },
    { path = "/usr/local/sbin/thyron-install-k3s", permissions = "0755", content = file("${local.t}/thyron-install-k3s.sh") },
    { path = "/usr/local/sbin/thyron-k3s-join", permissions = "0755", content = file("${local.t}/thyron-k3s-join.sh") },
  ]
  common_runcmd = [
    ["sysctl", "--system"],
    ["/usr/local/sbin/thyron-install-k3s"],
  ]
  k8s_settings = {
    k3s_version = var.k3s_version
    k3s_sha256  = var.k3s_sha256
    pod_cidr    = "10.42.0.0/16"
  }
}

module "servers" {
  source = "../node-group"

  name               = "${var.name}-k8s"
  role               = "k8s-server"
  server_count       = var.server_count
  region             = var.region
  contabo_region     = var.contabo_region
  product_id         = var.server_product_id
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  period_months      = var.period_months
  admin_cidrs        = var.admin_cidrs
  # API (private only: reached through SSH from admin_cidrs), etcd, kubelet; WireGuard pod network.
  private_tcp_ports = [6443, 2379, 2380, 10250]
  private_udp_ports = [51820]
  packages          = ["wireguard-tools"]
  node_settings     = local.k8s_settings
  files = concat(local.common_files, [
    { path = "/etc/rancher/k3s/config.yaml.d/10-thyron.yaml", permissions = "0600", content = file("${local.t}/k3s-server.yaml") },
    { path = "/etc/rancher/k3s/audit-policy.yaml", permissions = "0600", content = file("${local.t}/k3s-audit-policy.yaml") },
  ])
  runcmd = concat([["install", "-d", "-m", "0700", "/var/log/kubernetes"]], local.common_runcmd)
}

module "agents" {
  source = "../node-group"

  name               = "${var.name}-node"
  role               = "k8s-agent"
  server_count       = var.agent_count
  region             = var.region
  contabo_region     = var.contabo_region
  product_id         = var.agent_product_id
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  period_months      = var.period_months
  admin_cidrs        = var.admin_cidrs
  public_tcp_ports   = var.public_ingress ? [80, 443] : []
  private_tcp_ports  = [10250]
  private_udp_ports  = [51820]
  packages           = ["wireguard-tools"]
  node_settings      = local.k8s_settings
  files = concat(local.common_files, [
    { path = "/etc/rancher/k3s/config.yaml.d/10-thyron.yaml", permissions = "0600", content = file("${local.t}/k3s-agent.yaml") },
  ])
  runcmd = local.common_runcmd
}
