# syntax=docker/dockerfile:1.7
# THYRON efficiency test environment (M17): the tools image. The synthetic
# data seed, its JWKS, THYRON's synthetic model, k6, the rehearsal harness
# and the AI throughput driver, with psql (from the PostgreSQL image) for the
# seed's migrations and the restore check. Synthetic data only; never part
# of a deployment.
#   docker build -f infra/efficiency/tools.Dockerfile -t thyron-efficiency-tools .
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
ENV NODE_ENV=development npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/observability/package.json packages/observability/
COPY packages/audit-sdk/package.json packages/audit-sdk/
COPY services/core-api/package.json services/core-api/
# The seed needs jose and pg, which core-api depends on.
RUN npm ci --ignore-scripts && npm prune --omit=dev --ignore-scripts

FROM grafana/k6:1.4.2@sha256:3656673de3f30424e8ebcfa46acd9558d83b6a43612d0f668ffeac953950c6c7 AS k6

FROM postgres:16.6-bookworm@sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=k6 /usr/bin/k6 /usr/local/bin/k6
WORKDIR /repo
COPY --from=build /src/node_modules node_modules
COPY package.json ./
COPY database/migrations database/migrations
COPY database/scripts database/scripts
COPY database/tests/fixtures/helpers.sql database/tests/fixtures/seed.sql database/tests/fixtures/
COPY tests/load tests/load
COPY tools/rehearsal tools/rehearsal
COPY tools/synthetic-model tools/synthetic-model
COPY infra/efficiency/setup.sh infra/efficiency/init.sql infra/efficiency/ai-throughput.ts infra/efficiency/rehearsal-env.ts \
     infra/efficiency/rehearse.sh infra/efficiency/package.json infra/efficiency/
ENV K6_NO_USAGE_REPORT=true
RUN install -d -o postgres -g postgres -m 0700 /work
USER postgres
ENTRYPOINT []
