# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# THYRON hybrid link: one image for the Plane A gateway (`gateway`) and the
# Plane B agent (`agent`). Build from the repository root:
#   docker build -f services/hybrid-link/Dockerfile -t thyron/hybrid-link:<version> .
# It holds no key, certificate or configuration: everything comes from the
# deployment's secret store at run time (README).

FROM node:22.12.0-bookworm-slim@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213 AS build
ENV NODE_ENV=development \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/release-tools/package.json packages/release-tools/
COPY services/hybrid-link/package.json services/hybrid-link/
# Lifecycle scripts never run during install.
RUN npm ci --ignore-scripts
COPY packages/release-tools packages/release-tools
COPY services/hybrid-link services/hybrid-link
RUN npm run build -w @thyron/release-tools -w @thyron/hybrid-link \
 && npm prune --omit=dev --ignore-scripts

# --- Runtime: distroless Node.js 22, no shell or package manager ---------------
FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages/release-tools/package.json packages/release-tools/package.json
COPY --from=build /src/packages/release-tools/dist packages/release-tools/dist
COPY --from=build /src/services/hybrid-link/package.json services/hybrid-link/package.json
COPY --from=build /src/services/hybrid-link/dist services/hybrid-link/dist
USER 65532:65532
# The gateway's mutual-TLS port and its metrics port; the agent listens on nothing.
EXPOSE 8443 9464
ENTRYPOINT ["/nodejs/bin/node", "services/hybrid-link/dist/cli.js"]
CMD ["gateway"]
