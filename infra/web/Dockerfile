# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# THYRON web application image: one built application, served read-only by
# an unprivileged nginx. Nothing deployment-specific is built in: the API,
# identity provider and client id come from the environment at start
# (start.sh writes /config.json and the Content-Security-Policy), so one
# image serves every country and customer.
#
# Build from the repository root, after building the application:
#   docker build -f infra/web/Dockerfile --build-arg APP_DIST=apps/client-portal/dist -t thyron/client-portal:<version> .
# Run (read-only root file system; only /tmp is writable):
#   docker run --read-only --tmpfs /tmp -p 8080:8080 \
#     -e THYRON_API_BASE_URL=https://api.example/api/v1 -e THYRON_OIDC_ISSUER=https://id.example \
#     -e THYRON_OIDC_CLIENT_ID=thyron-client-portal thyron/client-portal:<version>
# The base image is pinned by tag and digest (policy K18); refresh it deliberately
# (tools/supply-chain/README.md).
FROM nginxinc/nginx-unprivileged:1.28-alpine@sha256:7377697a821c131a924a7105fafbe7414db4e9fcc77a6f08f776f33f141ec3f8

ARG APP_DIST
USER root
RUN if [ -z "${APP_DIST}" ]; then echo "--build-arg APP_DIST=<directory of the built application> is required" >&2; exit 1; fi \
 && rm -rf /etc/nginx/conf.d/* /etc/nginx/templates /usr/share/nginx/html/* /docker-entrypoint.d/*
COPY infra/web/nginx.conf.template infra/web/security-headers.conf.template /etc/thyron-web/
COPY infra/web/start.sh /usr/local/bin/thyron-web-start
COPY ${APP_DIST}/ /usr/share/nginx/html/
# The runtime configuration belongs to the deployment, never to the build.
RUN if [ -e /usr/share/nginx/html/config.json ]; then echo "the build output must not contain config.json" >&2; exit 1; fi \
 && test -f /usr/share/nginx/html/index.html \
 && find /usr/share/nginx/html/assets -type f \( -name '*.js' -o -name '*.css' -o -name '*.json' -o -name '*.svg' \) -size +1k -exec gzip -9 -k -n {} \; \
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
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/thyron-web-start"]
