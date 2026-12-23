# Prometheus adapter (worker autoscaling on queue depth)

The worker HorizontalPodAutoscaler (`infra/k8s/base/worker.yaml`) scales on
`thyron_queue_depth` per queue, an External metric. This directory installs
the [Prometheus adapter](https://github.com/kubernetes-sigs/prometheus-adapter)
that serves it (M16; rule K19):

| File | What |
|---|---|
| `adapter-config.yaml` | the rule file: `thyron_queue_depth` per namespace and queue, `max by (queue)` over 2 minutes |
| `rbac.yaml` | the adapter's service account, read access to namespaces and pods, delegated authentication, and External metrics read access for `kube-system/horizontal-pod-autoscaler` |
| `certificate.yaml` | the serving certificate (cert-manager, self-signed issuer) |
| `deployment.yaml` | two replicas, restricted Pod Security, a disruption budget, the Service |
| `apiservice.yaml` | `v1beta1.external.metrics.k8s.io`, TLS verified with the injected CA bundle |
| `networkpolicy.yaml` | ingress on 6443 only; egress to DNS, Prometheus and the API server |

## Install

Prerequisites in the cluster: the namespace `observability` (labelled
`thyron.io/role=observability`, where Prometheus runs and scrapes the
workers' metrics port with a `namespace` label), Prometheus, and
cert-manager. Then:

```sh
kubectl apply -k infra/k8s/platform/prometheus-adapter
kubectl get apiservice v1beta1.external.metrics.k8s.io        # Available: True
kubectl get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/thyron/thyron_queue_depth?labelSelector=queue%3Dpublishing"
kubectl -n thyron describe hpa worker                           # the five queue metrics have values
```

Patch per cluster: `--prometheus-url` in `deployment.yaml` (placeholder
`http://prometheus.observability.svc:9090/`) and the Prometheus pod labels
in `networkpolicy.yaml`.

The control-plane overlays scale their single idle worker on CPU and need no
adapter.

## Image digest (pending)

The image is `registry.k8s.io/prometheus-adapter/prometheus-adapter:v0.12.0`
by tag: its digest could not be resolved where this was written. The
Deployment declares it in annotation `thyron.io/digest-pending`, so
`check_policies.py` lists it as pending and `check_policies.py --release`
fails. Before production, resolve the digest (for example
`crane digest registry.k8s.io/prometheus-adapter/prometheus-adapter:v0.12.0`),
set the image to `...:v0.12.0@sha256:<digest>` and remove the annotation.

## Not verified here

The manifests are rendered and validated with kubeconform (Kubernetes 1.31,
cert-manager CRDs) and checked by K19; the adapter has not been run against a
real cluster and Prometheus.
