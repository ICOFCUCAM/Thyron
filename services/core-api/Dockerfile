# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# THYRON core API (also the worker image: same build, see infra/k8s/base/worker.yaml).
# Build from the repository root, so the npm workspace resolves:
#   docker build -f services/core-api/Dockerfile -t thyron/core-api:<version> .
#
# Base images are pinned by tag and digest (policy K18, infra/tools/check_policies.py),
# so a release build is reproducible; refresh the digests deliberately
# (tools/supply-chain/README.md), never by pulling a moving tag.

# --- Build: install the workspace, compile, drop development dependencies -----
FROM node:22.12.0-bookworm-slim@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213 AS build
ENV NODE_ENV=development \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/observability/package.json packages/observability/
COPY packages/audit-sdk/package.json packages/audit-sdk/
COPY services/core-api/package.json services/core-api/
# Lifecycle scripts never run during install.
RUN npm ci --ignore-scripts
COPY packages/observability packages/observability
COPY packages/audit-sdk packages/audit-sdk
COPY services/core-api services/core-api
RUN npm run build -w @thyron/observability -w @thyron/audit-sdk -w @thyron/core-api \
 && npm prune --omit=dev --ignore-scripts

# --- Runtime: distroless Node.js 22, no shell or package manager ---------------
FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages/observability/package.json packages/observability/package.json
COPY --from=build /src/packages/observability/dist packages/observability/dist
COPY --from=build /src/packages/audit-sdk/package.json packages/audit-sdk/package.json
COPY --from=build /src/packages/audit-sdk/dist packages/audit-sdk/dist
COPY --from=build /src/services/core-api/package.json services/core-api/package.json
COPY --from=build /src/services/core-api/dist services/core-api/dist
# Numeric non-root user (distroless "nonroot"), so Kubernetes can verify runAsNonRoot.
USER 65532:65532
EXPOSE 8080
CMD ["services/core-api/dist/main.js"]
