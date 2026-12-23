# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# THYRON public website image: the pre-built static site (apps/web/dist) served
# read-only by an unprivileged nginx on port 8080, with the site's own server
# configuration (apps/web/nginx). No scripts, no runtime configuration: the
# site's settings (site URL, indexing, enquiry address, security contact) are
# fixed when the site is built (apps/web/src/config.ts).
#
# Build from the repository root, after building the site:
#   THYRON_WEB_SITE_URL=https://<site> npm run build -w @thyron/web
#   docker build -f apps/web/Dockerfile -t thyron/web:<version> .
# Run (read-only root file system; only /tmp is writable):
#   docker run --read-only --tmpfs /tmp --cap-drop ALL -p 8080:8080 thyron/web:<version>
# The base image is pinned by tag and digest, as for infra/web (policy K18);
# refresh it deliberately (tools/supply-chain/README.md).
FROM nginxinc/nginx-unprivileged:1.28-alpine@sha256:7377697a821c131a924a7105fafbe7414db4e9fcc77a6f08f776f33f141ec3f8

USER root
RUN rm -rf /etc/nginx/conf.d /etc/nginx/templates /usr/share/nginx/html/* /docker-entrypoint.d \
 && mkdir -p /etc/nginx/thyron-site
COPY apps/web/nginx/nginx.conf /etc/nginx/nginx.conf
COPY apps/web/nginx/security-headers.conf /etc/nginx/thyron-site/security-headers.conf
COPY apps/web/dist/ /usr/share/nginx/html/
RUN test -f /usr/share/nginx/html/index.html -a -f /usr/share/nginx/html/404.html \
 || { echo "apps/web/dist is missing or incomplete: run npm run build -w @thyron/web first" >&2; exit 1; } \
 && if find /usr/share/nginx/html -name '*.js' | grep -q .; then echo "the site ships no JavaScript" >&2; exit 1; fi \
 && chown -R root:root /usr/share/nginx/html /etc/nginx \
 && chmod -R a=rX /usr/share/nginx/html /etc/nginx/thyron-site \
 && chmod 0444 /etc/nginx/nginx.conf \
 && nginx -t -q \
 && rm -rf /tmp/* /var/cache/nginx/*

USER 101:101
EXPOSE 8080
STOPSIGNAL SIGQUIT
HEALTHCHECK NONE
ENTRYPOINT ["nginx", "-g", "daemon off;"]
