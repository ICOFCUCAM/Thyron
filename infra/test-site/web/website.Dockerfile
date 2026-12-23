# syntax=docker/dockerfile:1.7
# THYRON hosted test site: the public website (apps/web), built from source and
# served by the same image definition as apps/web/Dockerfile. Only the build
# stage is specific to the test site, which builds from the repository where
# the release pipeline would hand over a built site. No site settings are set
# here, so the site is not indexed and shows no enquiry address (apps/web/src/config.ts).
#
# Build from the repository root:
#   docker build -f infra/test-site/web/website.Dockerfile -t thyron-test-website .
FROM node:22.12.0-bookworm-slim AS build
ENV NODE_ENV=production npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
WORKDIR /src
COPY . .
RUN npm ci --ignore-scripts --include=dev \
 && npm run build -w @thyron/web \
 && test -f apps/web/dist/index.html -a -f apps/web/dist/404.html \
 && if find apps/web/dist -name '*.js' | grep -q .; then echo "the site ships no JavaScript" >&2; exit 1; fi

FROM nginxinc/nginx-unprivileged:1.28-alpine@sha256:7377697a821c131a924a7105fafbe7414db4e9fcc77a6f08f776f33f141ec3f8
USER root
RUN rm -rf /etc/nginx/conf.d /etc/nginx/templates /usr/share/nginx/html/* /docker-entrypoint.d \
 && mkdir -p /etc/nginx/thyron-site
COPY apps/web/nginx/nginx.conf /etc/nginx/nginx.conf
COPY apps/web/nginx/security-headers.conf /etc/nginx/thyron-site/security-headers.conf
COPY --from=build /src/apps/web/dist/ /usr/share/nginx/html/
RUN chown -R root:root /usr/share/nginx/html /etc/nginx \
 && chmod -R a=rX /usr/share/nginx/html /etc/nginx/thyron-site \
 && chmod 0444 /etc/nginx/nginx.conf \
 && nginx -t -q \
 && rm -rf /tmp/* /var/cache/nginx/*
USER 101:101
EXPOSE 8080
STOPSIGNAL SIGQUIT
HEALTHCHECK NONE
ENTRYPOINT ["nginx", "-g", "daemon off;"]
