# syntax=docker/dockerfile:1.7
# THYRON hosted test site: the client-portal, built from source and served the way
# production serves it (infra/web: unprivileged nginx, runtime configuration
# from the environment). Only the build stage is specific to the test site,
# which builds from the repository where the release pipeline would hand over
# a built application.
#
# Build from the repository root:
#   docker build -f infra/test-site/web/client-portal.Dockerfile -t thyron-test-client-portal .
# Run with THYRON_API_BASE_URL, THYRON_OIDC_ISSUER, THYRON_OIDC_CLIENT_ID and
# THYRON_OIDC_AUDIENCE (see infra/web/start.sh and infra/test-site/README.md).
FROM node:22.12.0-bookworm-slim AS build
# A production build (NODE_ENV=production: Vite then emits production JSX and React), with
# the build tools, which are development dependencies, installed all the same.
ENV NODE_ENV=production npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
WORKDIR /src
COPY . .
RUN npm ci --ignore-scripts --include=dev \
 && npm run build -w @thyron/web-core -w @thyron/ui \
 && npm run build -w @thyron/client-portal \
 && if grep -rlE 'jsxDEV|react-jsx-dev-runtime' apps/client-portal/dist; then echo "the build is a development build" >&2; exit 1; fi

FROM nginxinc/nginx-unprivileged:1.28-alpine
USER root
RUN rm -rf /etc/nginx/conf.d/* /etc/nginx/templates /usr/share/nginx/html/* /docker-entrypoint.d/*
COPY infra/web/nginx.conf.template infra/web/security-headers.conf.template /etc/thyron-web/
COPY infra/web/start.sh /usr/local/bin/thyron-web-start
COPY --from=build /src/apps/client-portal/dist/ /usr/share/nginx/html/
RUN if [ -e /usr/share/nginx/html/config.json ]; then echo "the build output must not contain config.json" >&2; exit 1; fi \
 && test -f /usr/share/nginx/html/index.html \
 && chown -R root:root /usr/share/nginx/html /etc/thyron-web /usr/local/bin/thyron-web-start \
 && chmod -R a=rX /usr/share/nginx/html /etc/thyron-web \
 && chmod 0555 /usr/local/bin/thyron-web-start
ENV THYRON_RUNTIME_DIR=/tmp/thyron \
    THYRON_WEB_ROOT=/usr/share/nginx/html \
    THYRON_WEB_TEMPLATES=/etc/thyron-web \
    THYRON_WEB_PORT=8080
USER 101:101
EXPOSE 8080
STOPSIGNAL SIGQUIT
ENTRYPOINT ["/usr/local/bin/thyron-web-start"]
