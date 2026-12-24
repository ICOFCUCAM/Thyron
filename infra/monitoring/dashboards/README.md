# Grafana dashboards

Dashboards for the THYRON metrics of `../METRICS.md`, as Grafana JSON (schema 39).
Import them into the deployment's Grafana, choosing its Prometheus data source
for the `datasource` variable. Times are UTC. No panel names a person, a
tenant, a page or an address.

| Dashboard | File | Shows |
|---|---|---|
| THYRON speed | [speed.json](speed.json) | Page speed measured in real browsers (M22 beacon, off unless `RUM_ENABLED`) by application and country, the dashboards' per-tenant cache and read replica, and the outbox relay's message broker (THY-MON-64, THY-MON-65) |
