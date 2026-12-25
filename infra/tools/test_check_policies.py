#!/usr/bin/env python3
"""Tests that the policy checks catch what they claim to.

Run: python3 -I infra/tools/test_check_policies.py
"""
import copy
import os
import re
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_policies as cp  # noqa: E402
import render_kustomize  # noqa: E402

PROD = os.path.join(cp.OVERLAYS, "shared-cloud-prod")
PLANE_B = os.path.join(cp.OVERLAYS, "hybrid-plane-b")
ON_PREM = os.path.join(cp.OVERLAYS, "on-premises")
PRIVATE = os.path.join(cp.OVERLAYS, "private")
PLANE_A = os.path.join(cp.OVERLAYS, "hybrid-plane-a")
CONTROL_A = os.path.join(cp.OVERLAYS, "control-plane-region-a")
CONTROL_B = os.path.join(cp.OVERLAYS, "control-plane-region-b")


def find(docs, kind, name):
    return next(d for d in docs if d["kind"] == kind and d["metadata"]["name"] == name)


class KubernetesPolicies(unittest.TestCase):
    def setUp(self):
        self.docs = render_kustomize.render(PROD)

    def rules(self, docs, overlay="shared-cloud-prod"):
        r = cp.Report()
        cp.check_overlay(r, overlay, docs)
        return {e.split()[0] for e in r.errors}

    def test_rendered_overlay_passes(self):
        self.assertEqual(self.rules(self.docs), set())

    def test_missing_default_deny(self):
        docs = [d for d in self.docs if not (d["kind"] == "NetworkPolicy" and d["metadata"]["name"] == "default-deny-all")]
        self.assertIn("K1", self.rules(docs))

    def test_privileged_container(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]["containers"][0]["securityContext"]["privileged"] = True
        self.assertIn("K3", self.rules(docs))

    def test_root_user(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "worker")["spec"]["template"]["spec"]["securityContext"]["runAsUser"] = 0
        self.assertIn("K3", self.rules(docs))

    def test_writable_root_filesystem(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Job", "db-migrate")["spec"]["template"]["spec"]["containers"][0]["securityContext"]["readOnlyRootFilesystem"] = False
        self.assertIn("K3", self.rules(docs))

    def test_missing_limits(self):
        docs = copy.deepcopy(self.docs)
        del find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"]
        self.assertIn("K4", self.rules(docs))

    def test_latest_image(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]["containers"][0]["image"] = "example/core-api:latest"
        self.assertIn("K4", self.rules(docs))

    def test_inline_secret_object(self):
        docs = copy.deepcopy(self.docs)
        docs.append({"apiVersion": "v1", "kind": "Secret", "metadata": {"name": "x", "namespace": "thyron"}, "stringData": {"a": "b"}})
        self.assertIn("K5", self.rules(docs))

    def test_inline_secret_env(self):
        docs = copy.deepcopy(self.docs)
        c = find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]["containers"][0]
        c["env"] = [{"name": "VAULT_TOKEN", "value": "placeholder"}]
        self.assertIn("K5", self.rules(docs))

    def test_secret_in_configmap(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "ConfigMap", "core-api-config")["data"]["DATABASE_URL"] = "postgres://app:pw@db/thyron"
        self.assertIn("K5", self.rules(docs))

    def test_rolling_update_must_keep_capacity(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "core-api")["spec"]["strategy"]["rollingUpdate"]["maxUnavailable"] = 1
        self.assertIn("K6", self.rules(docs))

    def test_api_sizing(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "HorizontalPodAutoscaler", "core-api")["spec"]["minReplicas"] = 1
        self.assertIn("K6", self.rules(docs))

    def test_missing_migration_job(self):
        docs = [d for d in self.docs if d["kind"] != "Job"]
        self.assertIn("K7", self.rules(docs))

    def test_unknown_secret_store(self):
        docs = [d for d in self.docs if d["kind"] != "SecretStore"]
        self.assertIn("K8", self.rules(docs))

    def test_plane_b_rejects_ingress_from_addresses(self):
        docs = render_kustomize.render(PLANE_B)
        self.assertEqual(self.rules(docs, "hybrid-plane-b"), set())
        docs.append({"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
                     "metadata": {"name": "from-plane-a", "namespace": "thyron"},
                     "spec": {"podSelector": {}, "policyTypes": ["Ingress"],
                              "ingress": [{"from": [{"ipBlock": {"cidr": "10.30.0.0/16"}}]}]}})
        self.assertIn("K9", self.rules(docs, "hybrid-plane-b"))



class OnPremisesAndSovereignPolicies(unittest.TestCase):
    """K11 to K13 (M14): no cloud service on premises, no vendor standing access, customer keys for sovereign."""

    def setUp(self):
        self.docs = render_kustomize.render(ON_PREM)

    def rules(self, docs, overlay="on-premises"):
        r = cp.Report()
        cp.check_overlay(r, overlay, docs)
        return {e.split()[0] for e in r.errors}

    def site(self, docs):
        return find(docs, "ConfigMap", "thyron-site")["data"]

    def test_rendered_overlays_pass(self):
        self.assertEqual(self.rules(self.docs), set())
        self.assertEqual(self.rules(render_kustomize.render(PRIVATE), "private"), set())
        self.assertEqual(self.rules(render_kustomize.render(PLANE_B), "hybrid-plane-b"), set())

    def test_load_balancer_service(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Service", "core-api")["spec"]["type"] = "LoadBalancer"
        self.assertIn("K11", self.rules(docs))

    def test_cloud_annotation(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Service", "web")["metadata"]["annotations"] = {"service.beta.kubernetes.io/aws-load-balancer-type": "nlb"}
        self.assertIn("K11", self.rules(docs))
        docs = copy.deepcopy(self.docs)
        find(docs, "Ingress", "thyron")["metadata"]["annotations"] = {"alb.ingress.kubernetes.io/scheme": "internet-facing", "kubernetes.io/ingress.class": "gce"}
        self.assertIn("K11", self.rules(docs))
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "worker")["spec"]["template"]["metadata"]["annotations"] = {"eks.amazonaws.com/role-arn": "arn:aws:iam::111111111111:role/x"}
        self.assertIn("K11", self.rules(docs))

    def test_cloud_secret_store(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "SecretStore", "thyron")["spec"]["provider"] = {"aws": {"service": "SecretsManager", "region": "placeholder-1"}}
        self.assertIn("K11", self.rules(docs))

    def test_cloud_registry_image(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]["containers"][0]["image"] = "111111111111.dkr.ecr.placeholder-1.amazonaws.com/thyron/core-api:0.1.0"
        self.assertIn("K11", self.rules(docs))

    def test_ingress_without_class(self):
        docs = copy.deepcopy(self.docs)
        del find(docs, "Ingress", "thyron")["spec"]["ingressClassName"]
        self.assertIn("K11", self.rules(docs))

    def test_vendor_service_account(self):
        for overlay, path in (("on-premises", ON_PREM), ("private", PRIVATE), ("hybrid-plane-b", PLANE_B)):
            docs = render_kustomize.render(path)
            docs.append({"apiVersion": "v1", "kind": "ServiceAccount", "metadata": {"name": "thyron-support", "namespace": "thyron"}, "automountServiceAccountToken": False})
            self.assertIn("K12", self.rules(docs, overlay), overlay)
        docs = copy.deepcopy(self.docs)
        docs.append({"apiVersion": "v1", "kind": "ServiceAccount", "metadata": {"name": "helper", "namespace": "thyron", "labels": {"thyron.io/access": "vendor"}}})
        self.assertIn("K12", self.rules(docs))

    def test_binding_to_people(self):
        docs = copy.deepcopy(self.docs)
        docs.append({"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding", "metadata": {"name": "ops", "namespace": "thyron"},
                     "roleRef": {"apiGroup": "rbac.authorization.k8s.io", "kind": "Role", "name": "admin"},
                     "subjects": [{"kind": "Group", "name": "support-engineers", "apiGroup": "rbac.authorization.k8s.io"}]})
        self.assertIn("K12", self.rules(docs))

    def test_standing_access_declared(self):
        docs = copy.deepcopy(self.docs)
        self.site(docs)["VENDOR_STANDING_ACCESS"] = "true"
        self.assertIn("K12", self.rules(docs))

    def test_vendor_access_allowed_in_vendor_operated_overlay(self):
        docs = render_kustomize.render(PROD)
        docs.append({"apiVersion": "v1", "kind": "ServiceAccount", "metadata": {"name": "thyron-support", "namespace": "thyron"}})
        self.assertNotIn("K12", self.rules(docs, "shared-cloud-prod"))

    def test_sovereign_needs_customer_keys(self):
        docs = copy.deepcopy(self.docs)
        self.site(docs)["CUSTOMER_MANAGED_KEYS"] = "false"
        self.assertIn("K13", self.rules(docs))
        docs = copy.deepcopy(self.docs)
        self.site(docs)["KEY_MANAGEMENT"] = "cloud_kms"
        self.assertIn("K13", self.rules(docs))
        docs = copy.deepcopy(self.docs)
        self.site(docs)["TECHNICAL_MODE"] = "shared_cloud"
        self.assertIn("K13", self.rules(docs))
        docs = copy.deepcopy(self.docs)
        self.site(docs).update({"EDITION": "enterprise", "CUSTOMER_MANAGED_KEYS": "false"})
        self.assertNotIn("K13", self.rules(docs))

    def test_site_declaration_required_on_premises(self):
        docs = [d for d in self.docs if not (d["kind"] == "ConfigMap" and d["metadata"]["name"] == "thyron-site")]
        self.assertIn("K13", self.rules(docs))

class WebPolicies(unittest.TestCase):
    """K10: the web application component (M13)."""

    def setUp(self):
        self.docs = render_kustomize.render(PROD)

    def rules(self, docs):
        r = cp.Report()
        cp.check_overlay(r, "shared-cloud-prod", docs)
        return [e for e in r.errors if e.startswith("K10")]

    def test_rendered_overlays_pass(self):
        for o in sorted(os.listdir(cp.OVERLAYS)):
            r = cp.Report()
            cp.check_overlay(r, o, render_kustomize.render(os.path.join(cp.OVERLAYS, o)))
            self.assertEqual(r.errors, [], o)

    def test_missing_web(self):
        docs = [d for d in self.docs if not (d["kind"] == "Deployment" and d["metadata"]["name"] == "web")]
        self.assertTrue(self.rules(docs))

    def test_web_writable_root_filesystem(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "Deployment", "web")["spec"]["template"]["spec"]["containers"][0]["securityContext"]["readOnlyRootFilesystem"] = False
        r = cp.Report()
        cp.check_overlay(r, "shared-cloud-prod", docs)
        self.assertIn("K3", {e.split()[0] for e in r.errors})

    def test_web_ingress_from_anywhere(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "NetworkPolicy", "web-ingress")["spec"]["ingress"][0]["from"].append({"ipBlock": {"cidr": "0.0.0.0/0"}})
        self.assertTrue(any("ingress controller" in e for e in self.rules(docs)))

    def test_web_without_ingress_policy(self):
        docs = [d for d in self.docs if not (d["kind"] == "NetworkPolicy" and d["metadata"]["name"] == "web-ingress")]
        self.assertTrue(any("admits the ingress controller" in e for e in self.rules(docs)))

    def test_web_egress(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "NetworkPolicy", "allow-external-https")["spec"]["podSelector"]["matchExpressions"][0]["values"].append("web")
        self.assertTrue(any("beyond DNS" in e for e in self.rules(docs)))

    def test_web_config_plain_http(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "ConfigMap", "web-config")["data"]["THYRON_API_BASE_URL"] = "http://api.example.invalid/api/v1"
        self.assertTrue(any("THYRON_API_BASE_URL" in e for e in self.rules(docs)))

    def test_cors_origin_with_path_or_wildcard(self):
        for bad in ("https://app.example.invalid/portal", "*", "http://app.example.invalid"):
            docs = copy.deepcopy(self.docs)
            find(docs, "ConfigMap", "core-api-config")["data"]["WEB_ALLOWED_ORIGINS"] = bad
            self.assertTrue(any("WEB_ALLOWED_ORIGINS" in e for e in self.rules(docs)), bad)

    def test_web_sizing(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "HorizontalPodAutoscaler", "web")["spec"]["maxReplicas"] = 6
        r = cp.Report()
        cp.check_overlay(r, "shared-cloud-prod", docs)
        self.assertTrue(any(e.startswith("K6") and "web" in e for e in r.errors))


class LinkPolicies(unittest.TestCase):
    """K14: the hybrid link (M14): gateway in Plane A, outbound-only agent in Plane B."""

    def k11(self, docs, overlay):
        r = cp.Report()
        cp.check_overlay(r, overlay, docs)
        return [e for e in r.errors if e.startswith("K14")]

    def setUp(self):
        self.a = render_kustomize.render(PLANE_A)
        self.b = render_kustomize.render(PLANE_B)

    def test_rendered_planes_pass(self):
        self.assertEqual(self.k11(self.a, "hybrid-plane-a"), [])
        self.assertEqual(self.k11(self.b, "hybrid-plane-b"), [])

    def test_gateway_and_agent_required(self):
        a = [d for d in self.a if not (d["kind"] == "Deployment" and d["metadata"]["name"] == "link-gateway")]
        self.assertTrue(any("no link-gateway" in e for e in self.k11(a, "hybrid-plane-a")))
        b = [d for d in self.b if d["metadata"]["name"] != "link-agent"]
        self.assertTrue(any("no link-agent" in e for e in self.k11(b, "hybrid-plane-b")))

    def test_gateway_extra_ingress_port(self):
        docs = copy.deepcopy(self.a)
        find(docs, "NetworkPolicy", "link-gateway-ingress")["spec"]["ingress"][0]["ports"].append({"protocol": "TCP", "port": 8080})
        self.assertTrue(any("ports other than" in e for e in self.k11(docs, "hybrid-plane-a")))

    def test_gateway_metrics_from_anywhere(self):
        docs = copy.deepcopy(self.a)
        find(docs, "NetworkPolicy", "link-gateway-ingress")["spec"]["ingress"][1]["from"] = [{"ipBlock": {"cidr": "0.0.0.0/0"}}]
        self.assertTrue(any("observability" in e for e in self.k11(docs, "hybrid-plane-a")))

    def test_gateway_namespace_label(self):
        docs = copy.deepcopy(self.a)
        find(docs, "Namespace", "thyron-link")["metadata"]["labels"]["thyron.io/role"] = "ingress"
        self.assertTrue(any("link-gateway" in e for e in self.k11(docs, "hybrid-plane-a")))

    def test_agent_listening_port(self):
        docs = copy.deepcopy(self.b)
        find(docs, "StatefulSet", "link-agent")["spec"]["template"]["spec"]["containers"][0]["ports"] = [{"containerPort": 8080}]
        self.assertTrue(any("listens on nothing" in e for e in self.k11(docs, "hybrid-plane-b")))

    def test_agent_service(self):
        docs = copy.deepcopy(self.b)
        docs.append({"apiVersion": "v1", "kind": "Service", "metadata": {"name": "link-agent", "namespace": "thyron"},
                     "spec": {"selector": {"app.kubernetes.io/name": "link-agent"}, "ports": [{"port": 80}]}})
        self.assertTrue(any("Service selects the agent" in e for e in self.k11(docs, "hybrid-plane-b")))

    def test_agent_ingress_from_a_pod(self):
        docs = copy.deepcopy(self.b)
        docs.append({"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": {"name": "into-agent", "namespace": "thyron"},
                     "spec": {"podSelector": {"matchLabels": {"app.kubernetes.io/name": "link-agent"}}, "policyTypes": ["Ingress"],
                              "ingress": [{"from": [{"podSelector": {"matchLabels": {"app.kubernetes.io/name": "core-api"}}}]}]}})
        self.assertTrue(any("admits ingress to the agent" in e for e in self.k11(docs, "hybrid-plane-b")))

    def test_agent_egress_to_the_internet(self):
        docs = copy.deepcopy(self.b)
        find(docs, "NetworkPolicy", "allow-external-https")["spec"]["podSelector"]["matchExpressions"][0]["values"].append("link-agent")
        self.assertTrue(any("more than DNS" in e for e in self.k11(docs, "hybrid-plane-b")))

    def test_agent_without_link_egress(self):
        docs = [d for d in self.b if not (d["kind"] == "NetworkPolicy" and d["metadata"]["name"] == "allow-control-plane-link")]
        self.assertTrue(any("reach the control-plane endpoint" in e for e in self.k11(docs, "hybrid-plane-b")))

    def test_client_certificate_mounted_elsewhere(self):
        docs = copy.deepcopy(self.b)
        spec = find(docs, "Deployment", "core-api")["spec"]["template"]["spec"]
        spec["volumes"].append({"name": "link", "secret": {"secretName": "link-agent-tls"}})
        self.assertTrue(any("only link-agent may hold" in e for e in self.k11(docs, "hybrid-plane-b")))


class RegionPolicies(unittest.TestCase):
    """K15 and K16 (M15): residency per region, queue-based worker autoscaling, the multi-region control plane."""

    def setUp(self):
        self.prod = render_kustomize.render(PROD)
        self.ca = render_kustomize.render(CONTROL_A)
        self.cb = render_kustomize.render(CONTROL_B)

    def errors(self, docs, overlay, rule):
        r = cp.Report()
        cp.check_overlay(r, overlay, docs)
        return [e for e in r.errors if e.startswith(rule + " ")]

    def config(self, docs, name="core-api-config"):
        return find(docs, "ConfigMap", name)["data"]

    def test_rendered_overlays_pass(self):
        self.assertEqual(self.errors(self.prod, "shared-cloud-prod", "K15"), [])
        for docs, o in ((self.ca, "control-plane-region-a"), (self.cb, "control-plane-region-b")):
            r = cp.Report()
            cp.check_overlay(r, o, docs)
            self.assertEqual(r.errors, [], o)
        r = cp.Report()
        cp.check_control_planes(r, {"control-plane-region-a": cp.plane_of(self.ca), "control-plane-region-b": cp.plane_of(self.cb),
                                    "shared-cloud-prod": cp.plane_of(self.prod)})
        self.assertEqual(r.errors, [])

    def test_plane_and_region_required(self):
        docs = copy.deepcopy(self.prod)
        del self.config(docs)["THYRON_PLANE"]
        self.assertTrue(any("THYRON_PLANE" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod)
        self.config(docs)["THYRON_REGION"] = "region.example.invalid"
        self.assertTrue(any("not a placeholder" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_data_plane_never_fails_over(self):
        docs = copy.deepcopy(self.prod)
        self.config(docs)["CONTROL_PLANE_REGIONS"] = "us-east-1,other-region-1"
        self.assertTrue(any("lists no control-plane or failover regions" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_staff_settings_and_console_only_on_the_control_plane(self):
        docs = copy.deepcopy(self.prod)
        self.config(docs)["PLATFORM_OIDC_ISSUER"] = "https://staff.example.invalid/"
        self.assertTrue(any("PLATFORM_OIDC_ISSUER" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod) + [d for d in self.ca if d["metadata"]["name"] == "global-admin" and d["kind"] == "Deployment"]
        self.assertTrue(any("staff console" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_vendor_operated_data_plane_names_its_deployment(self):
        docs = copy.deepcopy(self.prod)
        del self.config(docs)["THYRON_DEPLOYMENT_CODE"]
        self.assertTrue(any("THYRON_DEPLOYMENT_CODE" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        # A customer-operated site may leave it out.
        private = render_kustomize.render(PRIVATE)
        self.assertNotIn("THYRON_DEPLOYMENT_CODE", self.config(private))
        self.assertEqual(self.errors(private, "private", "K15"), [])

    def test_evidence_and_secrets_stay_in_the_region(self):
        docs = copy.deepcopy(self.prod)
        self.config(docs)["EVIDENCE_S3_REGION"] = "other-region-1"
        self.assertTrue(any("evidence is kept in other-region-1" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod)
        find(docs, "SecretStore", "thyron")["spec"]["provider"]["aws"]["region"] = "other-region-1"
        self.assertTrue(any("secret store is in other-region-1" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_workers_scale_on_every_queue(self):
        docs = copy.deepcopy(self.prod)
        hpa = find(docs, "HorizontalPodAutoscaler", "worker")
        hpa["spec"]["metrics"] = [m for m in hpa["spec"]["metrics"]
                                  if (m.get("external") or {}).get("metric", {}).get("selector", {}).get("matchLabels", {}).get("queue") != "ai_tasks"]
        self.assertTrue(any("ai_tasks" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod)
        hpa = find(docs, "HorizontalPodAutoscaler", "worker")
        hpa["spec"]["metrics"] = [m for m in hpa["spec"]["metrics"] if m["type"] == "Resource"]
        self.assertTrue(any("do not scale on the depth" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_scale_down_protects_work_in_hand(self):
        docs = copy.deepcopy(self.prod)
        find(docs, "HorizontalPodAutoscaler", "worker")["spec"]["behavior"]["scaleDown"]["stabilizationWindowSeconds"] = 0
        self.assertTrue(any("scale-down must wait" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod)
        find(docs, "Deployment", "worker")["spec"]["template"]["spec"]["terminationGracePeriodSeconds"] = 60
        self.assertTrue(any("does not cover WORKER_SHUTDOWN_GRACE_MS" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))
        docs = copy.deepcopy(self.prod)
        del self.config(docs, "worker-config")["WORKER_SHUTDOWN_GRACE_MS"]
        self.assertTrue(any("WORKER_SHUTDOWN_GRACE_MS is not set" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_control_plane_runs_in_several_regions(self):
        docs = copy.deepcopy(self.ca)
        self.config(docs)["CONTROL_PLANE_REGIONS"] = "region-a"
        self.assertTrue(any("at least two distinct regions" in e for e in self.errors(docs, "control-plane-region-a", "K16")))
        docs = copy.deepcopy(self.ca)
        self.config(docs)["CONTROL_PLANE_REGIONS"] = "region-b,region-c"
        self.assertTrue(any("own THYRON_REGION" in e for e in self.errors(docs, "control-plane-region-a", "K16")))

    def test_control_plane_holds_no_tenant_work(self):
        for mutate, text in (
            (lambda d: self.config(d, "worker-config").__setitem__("AI_PROVIDER", "self_hosted"), "AI_PROVIDER must be none"),
            (lambda d: self.config(d).__setitem__("EVIDENCE_S3_BUCKET", "evidence-bucket"), "holds no evidence"),
            (lambda d: self.config(d).__setitem__("THYRON_DEPLOYMENT_CODE", "shared-1"), "serves no tenant"),
            (lambda d: find(d, "ExternalSecret", "worker")["spec"]["data"].append({"secretKey": "WORKER_DATABASE_URL", "remoteRef": {"key": "x"}}), "no workers' login"),
            (lambda d: find(d, "ExternalSecret", "core-api")["spec"].__setitem__("dataFrom", [{"extract": {"key": "thyron/connectors"}}]), "connector settings"),
            (lambda d: d.remove(find(d, "Deployment", "global-admin")), "staff console"),
            (lambda d: self.config(d).__setitem__("PLATFORM_OIDC_ISSUER", "http://staff.example.invalid/"), "PLATFORM_OIDC_ISSUER"),
            (lambda d: find(d, "SecretStore", "thyron")["spec"]["provider"]["aws"].__setitem__("region", "region-b"), "secret store is in region-b"),
        ):
            docs = copy.deepcopy(self.ca)
            mutate(docs)
            self.assertTrue(any(text in e for e in self.errors(docs, "control-plane-region-a", "K16")), text)

    def test_partner_expiry_check_runs_on_the_control_plane(self):
        docs = copy.deepcopy(self.ca)
        secret = find(docs, "ExternalSecret", "worker")
        secret["spec"]["data"] = [x for x in secret["spec"]["data"] if x["secretKey"] != "PARTNER_EXPIRY_DATABASE_URL"]
        self.assertTrue(any("PARTNER_EXPIRY_DATABASE_URL, the check's own login" in e for e in self.errors(docs, "control-plane-region-a", "K16")))
        docs = copy.deepcopy(self.prod)
        find(docs, "ExternalSecret", "worker")["spec"]["data"].append({"secretKey": "PARTNER_EXPIRY_DATABASE_URL", "remoteRef": {"key": "x"}})
        self.assertTrue(any("a data plane holds no PARTNER_EXPIRY_DATABASE_URL" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_contract_lifecycle_check_runs_on_the_control_plane(self):
        docs = copy.deepcopy(self.ca)
        secret = find(docs, "ExternalSecret", "worker")
        secret["spec"]["data"] = [x for x in secret["spec"]["data"] if x["secretKey"] != "COMMERCIAL_LIFECYCLE_DATABASE_URL"]
        self.assertTrue(any("COMMERCIAL_LIFECYCLE_DATABASE_URL, the check's own login" in e for e in self.errors(docs, "control-plane-region-a", "K16")))
        docs = copy.deepcopy(self.prod)
        find(docs, "ExternalSecret", "worker")["spec"]["data"].append({"secretKey": "COMMERCIAL_LIFECYCLE_DATABASE_URL", "remoteRef": {"key": "x"}})
        self.assertTrue(any("a data plane holds no COMMERCIAL_LIFECYCLE_DATABASE_URL" in e for e in self.errors(docs, "shared-cloud-prod", "K15")))

    def test_one_control_plane_overlay_per_region(self):
        def check(planes):
            r = cp.Report()
            cp.check_control_planes(r, planes)
            return r.errors
        a, b = cp.plane_of(self.ca), cp.plane_of(self.cb)
        self.assertTrue(any("region region-b needs exactly one" in e for e in check({"control-plane-region-a": a})))
        self.assertTrue(any("region region-a needs exactly one control-plane overlay, found 2" in e
                            for e in check({"control-plane-region-a": a, "copy": a, "control-plane-region-b": b})))
        other = (b[0], b[1], dict(b[2], CONTROL_PLANE_REGIONS="region-a,region-c"))
        self.assertTrue(any("list different CONTROL_PLANE_REGIONS" in e for e in check({"control-plane-region-a": a, "control-plane-region-b": other})))


class TerraformPolicies(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.tf = os.path.join(self.tmp, "terraform")
        shutil.copytree(cp.TF, self.tf, ignore=shutil.ignore_patterns(".terraform"))
        self._tf = cp.TF
        cp.TF = self.tf

    def tearDown(self):
        cp.TF = self._tf
        shutil.rmtree(self.tmp)

    def rules(self):
        r = cp.Report()
        cp.check_terraform(r)
        cp.check_terraform_m16(r)
        cp.check_terraform_contabo(r)
        cp.check_terraform_hetzner(r)
        return {e.split()[0] for e in r.errors}

    def edit(self, rel, pattern, repl):
        p = os.path.join(self.tf, rel)
        with open(p, encoding="utf-8") as f:
            text = f.read()
        new = re.sub(pattern, repl, text, count=1, flags=re.S)
        self.assertNotEqual(new, text, f"pattern not found in {rel}")
        with open(p, "w", encoding="utf-8") as f:
            f.write(new)

    def test_source_passes(self):
        self.assertEqual(self.rules(), set())

    def test_registration_key_missing(self):
        self.edit("modules/deployment-contract/main.tf", r"\n\s*access_locations\s*=\s*sort\(distinct\(var\.access_locations\)\)", "")
        self.assertIn("T1", self.rules())

    def test_stack_without_registration_output(self):
        self.edit("deployments/private/outputs.tf", r'output "deployment_registration"', 'output "registration"')
        self.assertIn("T1", self.rules())

    def test_backup_location_not_separate(self):
        self.edit("deployments/dedicated_cloud/main.tf", r"backup_locations\s*=\s*var\.backup_locations", "backup_locations = var.data_storage_locations")
        self.assertIn("T2", self.rules())

    def test_unvalidated_location(self):
        self.edit("modules/deployment-contract/variables.tf", r"setsubtract\(var\.ai_processing_locations, var\.allowed_ai_processing_locations\)",
                  "setsubtract(var.ai_processing_locations, var.ai_processing_locations)")
        self.assertIn("T2", self.rules())

    def test_data_tier_internet_route(self):
        self.edit("modules/aws/network/main.tf", r'resource "aws_route" "app_egress" \{\n  count                  = local.nat \? length\(local.azs\) : 0\n  route_table_id         = aws_route_table.app\[count.index\].id',
                  'resource "aws_route" "app_egress" {\n  count                  = local.nat ? length(local.azs) : 0\n  route_table_id         = aws_route_table.data.id')
        self.assertIn("T4", self.rules())

    def test_plane_a_with_database(self):
        with open(os.path.join(self.tf, "deployments/hybrid/plane_a/main.tf"), "a", encoding="utf-8") as f:
            f.write('\nmodule "db" {\n  source = "../../../modules/aws/postgres"\n}\n')
        self.assertIn("T5", self.rules())

    def test_shared_account(self):
        self.edit("environments/staging/terraform.tfvars", r'account_id\s*=\s*"222222222222"', 'account_id      = "333333333333"')
        self.assertIn("T6", self.rules())

    def test_literal_password(self):
        with open(os.path.join(self.tf, "modules/aws/postgres/main.tf"), "a", encoding="utf-8") as f:
            f.write('\nlocals {\n  password = "example-literal"\n}\n')
        self.assertIn("T7", self.rules())


    # --- M16: control plane (T8), national data plane (T9), edge (T10) ---

    def test_control_plane_region_with_default(self):
        self.edit("deployments/control_plane/variables.tf", r'(variable "writer_region" \{\n  description = "[^"]*"\n  type        = string)', r'\1\n  default     = "region-a"')
        self.assertIn("T8", self.rules())

    def test_control_plane_missing_region_root(self):
        shutil.rmtree(os.path.join(self.tf, "deployments/control_plane/example/region-b"))
        self.assertIn("T8", self.rules())

    def test_control_plane_root_with_other_regions(self):
        self.edit("deployments/control_plane/example/region-b/main.tf", r'regions    = \["region-a", "region-b"\]', 'regions    = ["region-a", "region-c"]')
        self.assertIn("T8", self.rules())

    def test_control_plane_database_not_following_the_role(self):
        self.edit("modules/aws/control-plane-region/main.tf", r"replicate_source_db = local\.writer \? null : var\.writer_database_reference", "replicate_source_db = null")
        self.assertIn("T8", self.rules())

    def test_control_plane_contract_without_overlay_check(self):
        self.edit("modules/control-plane-contract/variables.tf", r"== toset\(var\.control_plane_regions\)", "!= toset([])")
        self.assertIn("T8", self.rules())

    def test_national_root_with_default_country(self):
        self.edit("national_data_plane/variables.tf", r'(variable "country_code" \{\n  description = "[^"]*"\n  type        = string)', r'\1\n  default     = "XX"')
        self.assertIn("T9", self.rules())

    def test_national_root_with_literal_region(self):
        self.edit("national_data_plane/providers.tf", r"region              = var\.data_region", 'region              = "data-region-1"')
        self.assertIn("T9", self.rules())

    def test_shared_cloud_dropping_the_country(self):
        self.edit("deployments/shared_cloud/main.tf", r"\n  country_code    = var\.country_code", "")
        self.assertIn("T9", self.rules())

    def test_customer_record_with_failover(self):
        self.edit("modules/aws/edge-dns/main.tf", r'(resource "aws_route53_record" "customer" \{\n)', r'\1  set_identifier = "primary"\n  failover_routing_policy {\n    type = "PRIMARY"\n  }\n')
        self.assertIn("T10", self.rules())

    def test_staff_record_without_health_check(self):
        self.edit("modules/aws/edge-dns/main.tf", r"\n  health_check_id = aws_route53_health_check\.origin\[each\.value\.health_check\]\.id", "")
        self.assertIn("T10", self.rules())

    def test_edge_contract_without_readiness_path(self):
        self.edit("modules/edge-contract/variables.tf", r'var\.health_check\.path == "/health/ready"', 'var.health_check.path != ""')
        self.assertIn("T10", self.rules())

    # --- M19: Contabo (T11) ---

    def test_contabo_region_with_default(self):
        self.edit("modules/contabo/node-group/variables.tf", r'(variable "contabo_region" \{\n  description = "[^"]*"\n  type        = string)', r'\1\n  default     = "EU"')
        self.assertIn("T11", self.rules())

    def test_contabo_control_plane_role_not_from_the_contract(self):
        self.edit("deployments/control_plane_contabo/main.tf", r"role                      = module\.contract\.role", 'role                      = "writer"')
        self.assertIn("T11", self.rules())

    def test_contabo_control_plane_missing_region_root(self):
        shutil.rmtree(os.path.join(self.tf, "deployments/control_plane_contabo/example/region-b"))
        self.assertIn("T11", self.rules())

    def test_contabo_credentials_in_the_provider(self):
        self.edit("deployments/control_plane_contabo/example/region-a/main.tf", r'provider "contabo" \{\}', 'provider "contabo" {\n  oauth2_user = "someone"\n}')
        self.assertIn("T11", self.rules())

    def test_contabo_server_reinstalled_in_place(self):
        self.edit("modules/contabo/node-group/main.tf", r"ignore_changes = \[image_id, ssh_keys, default_user, user_data, root_password\]", "ignore_changes = [root_password]")
        self.assertIn("T11", self.rules())

    def test_contabo_public_bucket(self):
        self.edit("modules/contabo/object-storage/main.tf", r"public_sharing    = false", "public_sharing    = true")
        self.assertIn("T11", self.rules())

    def test_contabo_shared_cloud_without_evidence_location_check(self):
        self.edit("deployments/shared_cloud_contabo/main.tf", r"contains\(var\.data_storage_locations, var\.evidence_store\.location\)", "true")
        self.assertIn("T11", self.rules())

    def test_contabo_environments_share_state(self):
        self.edit("environments/contabo/staging/backend.hcl", r"thyron-tfstate-contabo-staging", "thyron-tfstate-contabo-prod")
        self.edit("environments/contabo/staging/backend.hcl", r"environments/contabo-staging/", "environments/contabo-prod/")
        self.assertIn("T11", self.rules())


    # --- D-48: a second provider for backups (T12) ---

    def test_terraform_passes_as_is(self):
        self.assertEqual(self.rules(), set())

    def test_hetzner_location_with_default(self):
        self.edit("deployments/hetzner_backup_target/variables.tf", r'(variable "hetzner_location" \{\n  description = "[^"]*"\n  type        = string)', r'\1\n  default     = "hel1"')
        self.assertIn("T12", self.rules())

    def test_hetzner_credentials_in_the_provider(self):
        self.edit("deployments/hetzner_backup_target/example/main.tf", r"(  minio_ssl    = true\n)", r'\1  minio_password = "not-here"\n')
        self.assertIn("T12", self.rules())

    def test_hetzner_public_bucket(self):
        self.edit("modules/hetzner/backup-target/main.tf", r'acl            = "private"', 'acl            = "public-read"')
        self.assertIn("T12", self.rules())

    def test_hetzner_bucket_not_protected(self):
        self.edit("modules/hetzner/backup-target/main.tf", r"prevent_destroy = true", "prevent_destroy = false")
        self.assertIn("T12", self.rules())

    def test_copy_target_not_checked_against_the_backup_region(self):
        self.edit("deployments/shared_cloud_contabo/main.tf", r"var\.backup_copy_target\.region == var\.backup_region", "true")
        self.assertIn("T12", self.rules())


class SupplyChainPolicies(unittest.TestCase):
    """K17 (image-signature admission policy) and K18 (release image builds), M15."""

    def setUp(self):
        self.policy = find(render_kustomize.render(os.path.join(cp.COMPONENTS, "image-signatures")), "ClusterPolicy", "thyron-signed-images")
        self.keyless = find(render_kustomize.render(os.path.join(cp.COMPONENTS, "image-signatures-keyless")), "ClusterPolicy", "thyron-keyless-signed-images")

    def rules(self, doc, overlay=None, component="image-signatures"):
        r = cp.Report()
        cp.check_image_policy(r, "test", doc, overlay=overlay, component=component)
        return r.errors

    def vi(self, doc):
        return doc["spec"]["rules"][0]["verifyImages"][0]

    def test_components_pass(self):
        r = cp.Report()
        self.assertEqual(cp.check_components(r), len([d for d in os.listdir(cp.COMPONENTS) if os.path.isdir(os.path.join(cp.COMPONENTS, d))]))
        self.assertEqual(r.errors, [])
        self.assertEqual(self.rules(self.keyless, component="image-signatures-keyless"), [])

    def test_audit_only_or_fail_open(self):
        p = copy.deepcopy(self.policy)
        self.vi(p)["failureAction"] = "Audit"
        self.assertTrue(any("Enforce" in e for e in self.rules(p)))
        p = copy.deepcopy(self.policy)
        p["spec"]["failurePolicy"] = "Ignore"
        self.assertTrue(any("failurePolicy" in e for e in self.rules(p)))

    def test_digest_and_signature_required(self):
        for k in ("required", "verifyDigest", "mutateDigest"):
            p = copy.deepcopy(self.policy)
            self.vi(p)[k] = False
            self.assertTrue(any(k in e for e in self.rules(p)), k)
        p = copy.deepcopy(self.policy)
        self.vi(p)["attestors"] = []
        self.assertTrue(any("no attestor" in e for e in self.rules(p)))

    def test_every_thyron_image_covered(self):
        p = copy.deepcopy(self.policy)
        self.vi(p)["imageReferences"] = ["registry.example/thyron/core-api"]
        self.assertTrue(any("imageReferences" in e for e in self.rules(p)))

    def test_key_checked_offline(self):
        p = copy.deepcopy(self.policy)
        self.vi(p)["attestors"][0]["entries"][0]["keys"]["rekor"] = {"url": "https://rekor.sigstore.dev"}
        self.assertTrue(any("offline" in e for e in self.rules(p)))

    def test_provenance_and_sbom_attestations_required(self):
        p = copy.deepcopy(self.policy)
        self.vi(p)["attestations"] = [a for a in self.vi(p)["attestations"] if a["type"] != cp.SLSA_PROVENANCE]
        self.assertTrue(any("SLSA" in e for e in self.rules(p)))
        p = copy.deepcopy(self.policy)
        del self.vi(p)["attestations"]
        self.assertTrue(any("SPDX" in e for e in self.rules(p)))

    def test_keyless_only_in_keyless_component_and_never_on_customer_sites(self):
        self.assertTrue(any("only a *-keyless component" in e for e in self.rules(self.keyless, component="image-signatures")))
        for overlay in ("on-premises", "private", "hybrid-plane-b"):
            self.assertTrue(any("customer-operated" in e for e in self.rules(self.keyless, overlay=overlay, component=None)), overlay)
        p = copy.deepcopy(self.keyless)
        self.vi(p)["attestors"][0]["entries"][0]["keyless"]["subjectRegExp"] = ".*"
        self.assertTrue(any("anchored" in e for e in self.rules(p, component="image-signatures-keyless")))

    def test_overlay_with_placeholder_key_refused_and_with_real_key_accepted(self):
        docs = render_kustomize.render(ON_PREM) + [copy.deepcopy(self.policy)]
        r = cp.Report()
        cp.check_overlay(r, "on-premises", docs)
        self.assertTrue(any(e.startswith("K17") and "placeholder" in e for e in r.errors), r.errors)
        p = copy.deepcopy(self.policy)
        pem = "-----BEGIN PUBLIC KEY-----\nTEST-ONLY\n-----END PUBLIC KEY-----"
        for vi in [self.vi(p)] + [a for a in self.vi(p)["attestations"]]:
            for e in cp._entries(vi["attestors"]):
                e["keys"]["publicKeys"] = pem
        r = cp.Report()
        cp.check_overlay(r, "on-premises", render_kustomize.render(ON_PREM) + [p])
        self.assertEqual(r.errors, [])

    def test_missing_offline_component(self):
        saved = cp.COMPONENTS
        tmp = tempfile.mkdtemp()
        try:
            shutil.copytree(os.path.join(saved, "global-admin"), os.path.join(tmp, "global-admin"))
            cp.COMPONENTS = tmp
            r = cp.Report()
            cp.check_components(r)
            self.assertTrue(any(e.startswith("K17") for e in r.errors))
        finally:
            cp.COMPONENTS = saved
            shutil.rmtree(tmp)

    def release_builds(self, edit=None, workflow_edit=None):
        tmp = tempfile.mkdtemp()
        try:
            for rel in cp.RELEASE_DOCKERFILES.values():
                os.makedirs(os.path.dirname(os.path.join(tmp, rel)), exist_ok=True)
                shutil.copyfile(os.path.join(cp.REPO, rel), os.path.join(tmp, rel))
            wf = os.path.join(tmp, "release-images.yml")
            shutil.copyfile(cp.RELEASE_WORKFLOW, wf)
            if edit:
                rel, old, new = edit
                with open(os.path.join(tmp, rel), encoding="utf-8") as f:
                    text = f.read()
                self.assertIn(old, text)
                with open(os.path.join(tmp, rel), "w", encoding="utf-8") as f:
                    f.write(text.replace(old, new))
            if workflow_edit:
                with open(wf, encoding="utf-8") as f:
                    text = f.read()
                old, new = workflow_edit if isinstance(workflow_edit, tuple) else (workflow_edit, "removed")
                self.assertIn(old, text)
                with open(wf, "w", encoding="utf-8") as f:
                    f.write(text.replace(old, new))
            r = cp.Report()
            cp.check_release_builds(r, repo=tmp, workflow=wf)
            return r.errors
        finally:
            shutil.rmtree(tmp)

    def test_release_builds_pass(self):
        self.assertEqual(self.release_builds(), [])

    def test_unpinned_base_image(self):
        errs = self.release_builds(("infra/docker/migrate.Dockerfile", "postgres:16.6-bookworm@sha256:", "postgres:16.6-bookworm AS x\n#"))
        self.assertTrue(any(e.startswith("K18") and "pinned" in e for e in errs), errs)

    def test_base_image_from_build_argument(self):
        errs = self.release_builds(("infra/web/Dockerfile", "FROM nginxinc/", "ARG BASE\nFROM ${BASE}\n#"))
        self.assertTrue(any("build argument" in e for e in errs), errs)

    def test_unpinned_frontend(self):
        errs = self.release_builds(("services/core-api/Dockerfile", "# syntax=docker/dockerfile:1.7@sha256:", "# syntax=docker/dockerfile:1.7\n#"))
        self.assertTrue(any("frontend" in e for e in errs), errs)

    def test_workflow_must_build_sign_and_attest_every_image(self):
        self.assertTrue(any("hybrid-link" in e for e in self.release_builds(workflow_edit="services/hybrid-link/Dockerfile")))
        self.assertTrue(any("reproducible" in e for e in self.release_builds(workflow_edit="SOURCE_DATE_EPOCH")))
        self.assertTrue(any("provenance" in e for e in self.release_builds(workflow_edit="slsaprovenance1")))

    def test_release_workflow_actions_are_pinned_by_commit(self):
        wf = cp.read(cp.RELEASE_WORKFLOW)
        pinned = re.search(r"actions/checkout@[0-9a-f]{40}", wf).group(0)
        for unpinned in ("actions/checkout@v4", "actions/checkout@main", "actions/checkout@11d5960"):
            errs = self.release_builds(workflow_edit=(pinned, unpinned))
            self.assertTrue(any(e.startswith("K18") and "full commit SHA" in e and unpinned in e for e in errs), (unpinned, errs))


class AdapterPolicies(unittest.TestCase):
    """K19: the Prometheus adapter install."""

    @classmethod
    def setUpClass(cls):
        cls.docs = render_kustomize.render(cp.ADAPTER_DIR)
        cls.hpa = render_kustomize.render(PROD)

    def check(self, docs):
        r = cp.Report()
        pending = cp.check_adapter(r, docs=docs, hpa_docs=self.hpa)
        return r.errors, pending

    def dep(self, docs):
        return find(docs, "Deployment", "prometheus-adapter")

    def test_install_passes_with_its_image_pending(self):
        errors, pending = self.check(copy.deepcopy(self.docs))
        self.assertEqual(errors, [])
        self.assertEqual(len(pending), 1)
        self.assertIn("not pinned by digest", pending[0])

    def test_digest_pinned_image_is_not_pending(self):
        docs = copy.deepcopy(self.docs)
        c = self.dep(docs)["spec"]["template"]["spec"]["containers"][0]
        c["image"] = c["image"] + "@sha256:" + "0" * 64
        errors, pending = self.check(docs)
        self.assertEqual((errors, pending), ([], []))

    def test_undeclared_tag_is_refused(self):
        docs = copy.deepcopy(self.docs)
        del self.dep(docs)["metadata"]["annotations"][cp.DIGEST_PENDING]
        errors, _ = self.check(docs)
        self.assertTrue(any(e.startswith("K19") and "pinned by digest" in e for e in errors), errors)

    def test_metric_without_rule_is_refused(self):
        docs = copy.deepcopy(self.docs)
        cm = find(docs, "ConfigMap", cp.ADAPTER_CONFIGMAP)
        cm["data"]["config.yaml"] = cm["data"]["config.yaml"].replace("as: thyron_queue_depth", "as: other_metric").replace("thyron_queue_depth{", "other_metric{")
        errors, _ = self.check(docs)
        self.assertTrue(any("thyron_queue_depth" in e and "no externalRules" in e for e in errors), errors)

    def test_sum_instead_of_max_is_refused(self):
        docs = copy.deepcopy(self.docs)
        cm = find(docs, "ConfigMap", cp.ADAPTER_CONFIGMAP)
        cm["data"]["config.yaml"] = cm["data"]["config.yaml"].replace("max by (queue)", "sum by (queue)")
        errors, _ = self.check(docs)
        self.assertTrue(any("max by (queue)" in e for e in errors), errors)

    def test_skipping_tls_verification_is_refused(self):
        docs = copy.deepcopy(self.docs)
        api = find(docs, "APIService", cp.EXTERNAL_METRICS_API)
        api["spec"]["insecureSkipTLSVerify"] = True
        del api["metadata"]["annotations"]
        errors, _ = self.check(docs)
        self.assertTrue(any("TLS" in e for e in errors), errors)
        self.assertTrue(any("CA bundle" in e for e in errors), errors)

    def test_apiservice_elsewhere_is_refused(self):
        docs = copy.deepcopy(self.docs)
        find(docs, "APIService", cp.EXTERNAL_METRICS_API)["spec"]["service"]["name"] = "something-else"
        errors, _ = self.check(docs)
        self.assertTrue(any("does not point at the adapter" in e for e in errors), errors)

    def test_autoscaler_without_read_access_is_refused(self):
        docs = [d for d in copy.deepcopy(self.docs) if not (d["kind"] == "ClusterRoleBinding" and d["metadata"]["name"] == "thyron-external-metrics-reader")]
        errors, _ = self.check(docs)
        self.assertTrue(any("horizontal-pod-autoscaler" in e for e in errors), errors)

    def test_rule_file_not_mounted_is_refused(self):
        docs = copy.deepcopy(self.docs)
        c = self.dep(docs)["spec"]["template"]["spec"]["containers"][0]
        c["args"] = [a if not a.startswith("--config=") else "--config=/elsewhere/config.yaml" for a in c["args"]]
        errors, _ = self.check(docs)
        self.assertTrue(any("--config" in e for e in errors), errors)

    def test_unhardened_or_single_adapter_is_refused(self):
        docs = copy.deepcopy(self.docs)
        d = self.dep(docs)
        d["spec"]["replicas"] = 1
        d["spec"]["template"]["spec"]["containers"][0]["securityContext"]["readOnlyRootFilesystem"] = False
        errors, _ = self.check(docs)
        self.assertTrue(any("2 replicas" in e for e in errors), errors)
        self.assertTrue(any("readOnlyRootFilesystem" in e for e in errors), errors)

    def test_release_mode_fails_on_pending_digest(self):
        self.assertEqual(cp.main(["check_policies.py", "--release"]), 1)


class EdgePolicies(unittest.TestCase):
    """K20: edge routing against the overlays."""

    @classmethod
    def setUpClass(cls):
        cls.planes = {o: cp.plane_of(render_kustomize.render(os.path.join(cp.OVERLAYS, o)))
                      for o in sorted(os.listdir(cp.OVERLAYS)) if os.path.isdir(os.path.join(cp.OVERLAYS, o))}
        with open(cp.EDGE_ROUTING, encoding="utf-8") as fh:
            cls.routing = cp.yaml.safe_load(fh)

    def check(self, routing=None, planes=None):
        tmp = tempfile.mkdtemp()
        try:
            path = os.path.join(tmp, "routing.yaml")
            with open(path, "w", encoding="utf-8") as fh:
                cp.yaml.safe_dump(routing if routing is not None else self.routing, fh)
            r = cp.Report()
            cp.check_edge(r, routing_path=path, planes=planes if planes is not None else self.planes)
            return r.errors
        finally:
            shutil.rmtree(tmp)

    def mutated(self, fn):
        routing = copy.deepcopy(self.routing)
        fn(routing)
        return self.check(routing)

    def test_routing_passes(self):
        self.assertEqual(self.check(), [])

    def test_regions_differing_from_the_overlays(self):
        errs = self.mutated(lambda x: x.update(control_plane_regions=["region-a", "region-c"]))
        self.assertTrue(any("CONTROL_PLANE_REGIONS" in e for e in errs), errs)

    def test_missing_staff_origin(self):
        errs = self.mutated(lambda x: x["staff"]["origins"].pop("region-b"))
        self.assertTrue(any("one origin per control-plane region" in e for e in errs), errs)

    def test_liveness_instead_of_readiness(self):
        errs = self.mutated(lambda x: x["health_check"].update(path="/health/live"))
        self.assertTrue(any("/health/ready" in e for e in errs), errs)

    def test_retrying_misdirected_requests(self):
        errs = self.mutated(lambda x: x.update(misdirected_requests="retry"))
        self.assertTrue(any("pass_through" in e for e in errs), errs)

    def test_data_plane_failover(self):
        errs = self.mutated(lambda x: x["data_planes"]["shared-cloud-prod"].update(failover={"host": "elsewhere.thyron.example.invalid"}))
        self.assertTrue(any("no failover" in e for e in errs), errs)

    def test_data_plane_without_overlay(self):
        errs = self.mutated(lambda x: x["data_planes"]["shared-cloud-prod"].update(region="other-region-1"))
        self.assertTrue(any("no data-plane overlay" in e for e in errs), errs)

    def test_host_shared_by_staff_and_customers(self):
        errs = self.mutated(lambda x: x["staff"]["hostnames"].append("api.thyron.example.invalid"))
        self.assertTrue(any("also a staff host name" in e for e in errs), errs)

    def test_overlay_not_accepting_the_staff_host(self):
        planes = copy.deepcopy(self.planes)
        cfg = planes["control-plane-region-a"][2]
        cfg["WEB_ALLOWED_ORIGINS"] = "https://console.region-a.internal.thyron.example.invalid"
        errs = self.check(planes=planes)
        self.assertTrue(any("WEB_ALLOWED_ORIGINS" in e and "control-plane-region-a" in e for e in errs), errs)


class ReliabilityPolicies(unittest.TestCase):
    """R1 readiness gates and R2 CronJob shape (M22)."""
    STAGING = os.path.join(cp.OVERLAYS, "shared-cloud-staging")

    def errors(self, mutate, overlay=None):
        docs = render_kustomize.render(overlay or self.STAGING)
        mutate(docs)
        r = cp.Report()
        cp.check_overlay(r, "shared-cloud-staging", docs)
        return r.errors

    def test_rendered_overlay_passes(self):
        self.assertEqual([e for e in self.errors(lambda d: None) if e.startswith(("R1", "R2"))], [])

    def test_min_ready_seconds(self):
        errs = self.errors(lambda d: find(d, "Deployment", "core-api")["spec"].pop("minReadySeconds"))
        self.assertTrue(any(e.startswith("R1") and "minReadySeconds" in e for e in errs), errs)

    def test_progress_deadline(self):
        errs = self.errors(lambda d: find(d, "Deployment", "worker")["spec"].update(progressDeadlineSeconds=7200))
        self.assertTrue(any(e.startswith("R1") and "progressDeadlineSeconds" in e for e in errs), errs)

    def test_cron_job_shape(self):
        def mutate(d):
            cj = find(d, "CronJob", "restore-test")["spec"]
            cj.pop("timeZone")
            cj["concurrencyPolicy"] = "Allow"
            cj["jobTemplate"]["spec"].pop("activeDeadlineSeconds")
        errs = [e for e in self.errors(mutate) if e.startswith("R2")]
        self.assertEqual(len(errs), 3, errs)

    def test_restore_test_starts_suspended(self):
        docs = render_kustomize.render(self.STAGING)
        self.assertTrue(find(docs, "CronJob", "restore-test")["spec"]["suspend"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
