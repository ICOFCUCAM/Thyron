# Build from the repository root:  docker build -f services/core-api/Dockerfile .
FROM node:22-bookworm-slim AS build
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
 && npm prune --omit=dev

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages/observability/package.json packages/observability/package.json
COPY --from=build /src/packages/observability/dist packages/observability/dist
COPY --from=build /src/packages/audit-sdk/package.json packages/audit-sdk/package.json
COPY --from=build /src/packages/audit-sdk/dist packages/audit-sdk/dist
COPY --from=build /src/services/core-api/package.json services/core-api/package.json
COPY --from=build /src/services/core-api/dist services/core-api/dist
USER nonroot
EXPOSE 8080
CMD ["services/core-api/dist/main.js"]
