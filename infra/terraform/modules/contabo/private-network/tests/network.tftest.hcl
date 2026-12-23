# Run with: terraform init -backend=false && terraform test (Contabo mocked).

mock_provider "contabo" {
  mock_resource "contabo_private_network" {
    defaults = {
      id   = "7"
      cidr = "10.0.0.0/22"
      instances = [
        { instance_id = 100, display_name = "a", name = "a", status = "ok", error_message = "", private_ip_config = [{ v4 = [{ ip = "10.0.0.10", gateway = "10.0.0.1", netmask_cidr = 22 }] }] },
        { instance_id = 101, display_name = "b", name = "b", status = "ok", error_message = "", private_ip_config = [{ v4 = [{ ip = "10.0.0.11", gateway = "10.0.0.1", netmask_cidr = 22 }] }] },
      ]
    }
  }
}

variables {
  name           = "thyron-test"
  contabo_region = "LOCATION-A"
  instance_ids   = [100, 101]
}

run "private_addresses_by_instance" {
  command = apply
  assert {
    condition     = output.private_ipv4["100"] == "10.0.0.10" && output.private_ipv4["101"] == "10.0.0.11" && length(output.private_ipv4) == 2
    error_message = "each server's private address is found by its Contabo id"
  }
  assert {
    condition     = contabo_private_network.this.region == "LOCATION-A"
    error_message = "the network is in the input's region"
  }
}
