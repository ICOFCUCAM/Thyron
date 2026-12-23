# Run with: terraform init -backend=false && terraform test (Contabo mocked).

mock_provider "contabo" {
  mock_resource "contabo_instance" {
    defaults = {
      id        = "100"
      ip_config = [{ v4 = [{ ip = "203.0.113.10", gateway = "203.0.113.1", netmask_cidr = 24 }], v6 = [] }]
    }
  }
}

variables {
  name               = "thyron-test-node"
  role               = "k8s-agent"
  server_count       = 2
  region             = "region-a"
  contabo_region     = "LOCATION-A"
  product_id         = "P1"
  image_id           = "image-1"
  ssh_key_secret_ids = [1]
  admin_cidrs        = ["198.51.100.0/28"]
  public_tcp_ports   = [80, 443]
  private_tcp_ports  = [10250]
}

run "servers_firewall_and_cloud_init" {
  command = apply
  assert {
    condition     = [for s in output.servers : s.name] == ["thyron-test-node-0", "thyron-test-node-1"] && output.servers[0].public_ipv4 == "203.0.113.10"
    error_message = "servers are named by index and report their public address"
  }
  assert {
    condition     = contabo_instance.this[0].region == "LOCATION-A" && contabo_instance.this[0].default_user == "admin"
    error_message = "the region is the input's, never Contabo's default; the login is the administrative user"
  }
  assert {
    condition     = length(contabo_firewall.this.rules[0].inbound) == 2 && contabo_firewall.this.status == "active"
    error_message = "SSH from the administrators and the public ports: two rules, nothing else"
  }
  assert {
    condition     = tolist(contabo_firewall.this.rules[0].inbound[0].src_cidr[0].ipv4) == tolist(["198.51.100.0/28"])
    error_message = "SSH is open to the administrators' addresses only"
  }
  assert {
    condition     = startswith(output.user_data[0], "#cloud-config\n") && strcontains(output.user_data[0], "PasswordAuthentication no") && strcontains(output.user_data[1], "thyron-test-node-1")
    error_message = "cloud-init hardens SSH and names each server"
  }
}

run "ssh_from_anywhere_is_refused" {
  command = plan
  variables {
    admin_cidrs = ["0.0.0.0/0"]
  }
  expect_failures = [var.admin_cidrs]
}

run "a_server_needs_an_ssh_key" {
  command = plan
  variables {
    ssh_key_secret_ids = []
  }
  expect_failures = [var.ssh_key_secret_ids]
}
