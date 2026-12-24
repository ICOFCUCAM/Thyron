# syntax=docker/dockerfile:1.7
# THYRON hosted test site: the core in one container. PostgreSQL 16 with every
# migration and the synthetic test data, and core-api with its background
# workers. For the test site only: production runs these as separate,
# hardened services (infra/k8s), never with sample data.
#
# Build from the repository root:
#   docker build -f infra/test-site/core/Dockerfile -t thyron-test-core .
# Keep /var/lib/thyron-test on a volume (the database and the generated
# database passwords). Settings: see start.sh.
FROM node:22.12.0-bookworm-slim AS build
ENV NODE_ENV=development npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/observability/package.json packages/observability/
COPY packages/audit-sdk/package.json packages/audit-sdk/
COPY services/core-api/package.json services/core-api/
RUN npm ci --ignore-scripts
COPY packages/observability packages/observability
COPY packages/audit-sdk packages/audit-sdk
COPY services/core-api services/core-api
RUN npm run build -w @thyron/observability -w @thyron/audit-sdk -w @thyron/core-api \
 && npm prune --omit=dev --ignore-scripts

FROM postgres:16-bookworm
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages/observability/package.json packages/observability/package.json
COPY --from=build /src/packages/observability/dist packages/observability/dist
COPY --from=build /src/packages/audit-sdk/package.json packages/audit-sdk/package.json
COPY --from=build /src/packages/audit-sdk/dist packages/audit-sdk/dist
COPY --from=build /src/services/core-api/package.json services/core-api/package.json
COPY --from=build /src/services/core-api/dist services/core-api/dist
COPY database/migrations /app/database/migrations
COPY database/tests/fixtures/helpers.sql database/tests/fixtures/seed.sql /app/database/fixtures/
COPY tests/e2e/fixtures/e2e-extra.sql /app/database/fixtures/e2e-extra.sql
COPY tests/e2e/fixtures/agency-portal/seed.sql /app/database/fixtures/agency-portal.sql
COPY tests/e2e/fixtures/staff/staff.sql /app/database/fixtures/staff.sql
# The launch rehearsal's country XT (docs/pilot/rehearsal-country.md), loaded once per volume.
COPY tests/rehearsal/fixtures/ /app/database/fixtures/rehearsal/
COPY infra/test-site/core/start.sh /usr/local/bin/thyron-test-core
# AI settings (M17) and THYRON's synthetic model, the stand-in that
# THYRON_TEST_AI_PROVIDER=synthetic runs on the loopback interface (not a
# language model; see tools/synthetic-model).
COPY infra/test-site/core/ai-settings.sh /usr/local/lib/thyron-test/ai-settings.sh
COPY tools/synthetic-model/synthetic-model.ts tools/synthetic-model/package.json /app/tools/synthetic-model/
# The volume's mount point, owned by the account everything runs as (a new
# volume takes this owner): start.sh needs no privilege at all.
RUN chmod 0555 /usr/local/bin/thyron-test-core && chmod 0444 /usr/local/lib/thyron-test/ai-settings.sh \
 && install -d -o postgres -g postgres -m 0700 /var/lib/thyron-test
USER postgres
ENV PORT=8080
EXPOSE 8080
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/thyron-test-core"]
