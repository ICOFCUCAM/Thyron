# syntax=docker/dockerfile:1.7
# The THYRON homepage copy, built and served as a static site by an
# unprivileged nginx. Build with this folder as the context:
#   docker build -t thyron-home reference/exitos-homepage
FROM node:22.12.0-bookworm-slim AS build
ENV npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
WORKDIR /src
COPY package.json package-lock.json ./
COPY vendor vendor
RUN npm ci --ignore-scripts
COPY . .
RUN NODE_ENV=production npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
USER root
RUN rm -rf /etc/nginx/conf.d/* /usr/share/nginx/html/*
COPY nginx.conf /etc/nginx/conf.d/site.conf
COPY --from=build /src/dist/ /usr/share/nginx/html/
RUN chmod -R a=rX /usr/share/nginx/html /etc/nginx/conf.d
USER 101:101
EXPOSE 8080
STOPSIGNAL SIGQUIT
