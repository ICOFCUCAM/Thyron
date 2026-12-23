# Run with: terraform init -backend=false && terraform test
# Plans only: the buckets are protected from destruction, so an applied test
# could not clean up. Address wiring is tested in modules/contabo/node-group.
# The Contabo provider is mocked (no account, no network): this proves how the
# stack wires the contract, the writer and the replicas, the cloud-init it
# renders and the firewall it asks for, not that Contabo accepts them.

mock_provider "contabo" {
  mock_resource "contabo_instance" {
    defaults = {
      id        = "100"
      ip_config = [{ v4 = [{ ip = "203.0.113.10", gateway = "203.0.113.1", netmask_cidr = 24 }], v6 = [] }]
    }
  }
  mock_resource "contabo_private_network" {
    defaults = {
      id   = "7"
      cidr = "10.0.0.0/22"
      instances = [{
        instance_id       = 100
        display_name      = "n"
        name              = "n"
        status            = "ok"
        error_message     = ""
        private_ip_config = [{ v4 = [{ ip = "10.0.0.10", gateway = "10.0.0.1", netmask_cidr = 22 }] }]
      }]
    }
  }
  mock_data "contabo_object_storage" {
    defaults = { region = "LOCATION-A", s3_url = "https://storage-a.example.invalid" }
  }
}

override_data {
  target = module.region.module.postgres.data.contabo_object_storage.backup
  values = { region = "LOCATION-B", s3_url = "https://storage-b.example.invalid" }
}

variables {
  control_plane_regions         = ["region-a", "region-b"]
  control_plane_regions_setting = "region-a,region-b"
  region                        = "region-a"
  writer_region                 = "region-a"
  backup_region                 = "region-b"
  contabo_region                = "LOCATION-A"
  object_storage_id             = "os-a"
  backup_object_storage_id      = "os-b"
  s3_signing_region             = "signing-region"
  name                          = "thyron-cp-region-a"
  bucket_prefix                 = "thyron-cp-region-a"
  image_id                      = "image-1"
  ssh_key_secret_ids            = [1]
  admin_cidrs                   = ["198.51.100.0/28"]
  k8s_server_product_id         = "P1"
  k8s_agent_product_id          = "P2"
  k3s_version                   = "v1.31.4+k3s1"
  k3s_sha256                    = "0000000000000000000000000000000000000000000000000000000000000000"
  database_product_id           = "P3"
  database_volume_gb            = 100
  database_host_name            = "db.region-a.example.invalid"
}

run "writer_region_builds_the_writer_and_copies_its_backups" {
  command = plan
  assert {
    condition     = output.database_role == "writer" && module.region.replicates_from == null
    error_message = "region-a holds the writer and replicates nothing"
  }
  assert {
    condition     = module.region.backup_copy_regions == tolist(["region-b"])
    error_message = "the writer's backups are copied to the backup region"
  }
  assert {
    condition     = output.core_api_settings.THYRON_REGION == "region-a" && output.core_api_settings.THYRON_PLANE == "control"
    error_message = "the overlay settings name this region and the control plane"
  }
  assert {
    condition     = length(output.bootstrap_inventory.k8s_servers) == 3 && length(output.bootstrap_inventory.k8s_agents) == 3 && length(output.bootstrap_inventory.postgres) == 2
    error_message = "three etcd servers, three workers and two database servers"
  }
}

run "user_data_holds_no_secret_and_pins_k3s" {
  command = plan
  assert {
    condition = alltrue([for u in concat(module.region.user_data.kubernetes.servers, module.region.user_data.kubernetes.agents, module.region.user_data.postgres) :
    !strcontains(u, "PRIVATE KEY") && !strcontains(u, "token:") && !strcontains(u, "requirepass")])
    error_message = "cloud-init carries no key, token or password"
  }
  assert {
    condition     = alltrue([for u in module.region.user_data.kubernetes.servers : strcontains(u, "secrets-encryption: true") && strcontains(u, "0000000000000000000000000000000000000000000000000000000000000000")])
    error_message = "servers encrypt Secrets and refuse a k3s binary with another checksum"
  }
  assert {
    condition     = alltrue([for u in module.region.user_data.postgres : strcontains(u, "create_main_cluster = false") && strcontains(u, "repo2-s3-endpoint=storage-b.example.invalid") && strcontains(u, "repo1-cipher-type=aes-256-cbc")])
    error_message = "no unencrypted cluster at install; encrypted backups to both locations"
  }
}

run "replica_region_follows_the_writer" {
  command = plan
  variables {
    writer_region             = "region-b"
    writer_database_reference = "192.0.2.20"
    peer_cidrs                = ["192.0.2.20/32"]
  }
  assert {
    condition     = output.database_role == "replica" && module.region.replicates_from == "192.0.2.20"
    error_message = "region-a holds a replica of region-b's writer"
  }
  assert {
    condition     = length(module.region.backup_copy_regions) == 0
    error_message = "only the writer copies backups"
  }
  assert {
    condition     = alltrue([for u in module.region.user_data.postgres : strcontains(u, "hostssl replication  replicator  192.0.2.20/32  scram-sha-256")])
    error_message = "the peer reaches the database over TLS with SCRAM only"
  }
}

run "an_arn_is_not_a_contabo_reference" {
  command = plan
  variables {
    writer_region             = "region-b"
    writer_database_reference = "arn:aws:rds:region-b:666666666666:db:thyron-cp-region-b"
  }
  expect_failures = [var.writer_database_reference]
}

run "contabo_region_is_required" {
  command = plan
  variables {
    contabo_region = " "
  }
  expect_failures = [var.contabo_region]
}
