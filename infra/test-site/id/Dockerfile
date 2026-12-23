# syntax=docker/dockerfile:1.7
# THYRON hosted test site: the sign-in service (Keycloak), with two realms of
# synthetic test users (realms/, written by make_realms.py). For the test site
# only; production uses the identity provider each deployment chooses.
#
# Environment (set on the deployment, never in this file):
#   KC_HOSTNAME                    public address, e.g. https://thyron-id.deploypro.us
#   KC_BOOTSTRAP_ADMIN_USERNAME    first administrator (master realm)
#   KC_BOOTSTRAP_ADMIN_PASSWORD
#   THYRON_TEST_INITIAL_PASSWORD   every test user's first, temporary password
#   THYRON_TEST_CLIENT_URL, THYRON_TEST_AGENCY_URL, THYRON_TEST_ADMIN_URL
#                                  the three applications' addresses (redirects)
# Keep /opt/keycloak/data/h2 (the database) on a volume: the realms are imported once, on the
# first start, and what people set up afterwards (passwords, authenticator
# apps) is kept there. start.sh locks that folder for the container's life, so
# a new container started before the old one stops waits for it (only one
# Keycloak may open the H2 file).
#
# Build from the repository root:
#   docker build -f infra/test-site/id/Dockerfile -t thyron-test-id .

# A static BusyBox, for the start script's lock and placeholder (the Keycloak image has neither).
FROM busybox:1.37.0-musl AS busybox

FROM keycloak/keycloak:26.4.5 AS build
ENV KC_DB=dev-file \
    KC_HEALTH_ENABLED=true
RUN /opt/keycloak/bin/kc.sh build

FROM keycloak/keycloak:26.4.5
COPY --from=build /opt/keycloak/ /opt/keycloak/
COPY --chown=1000:0 infra/test-site/id/realms/ /opt/keycloak/data/import/
COPY --from=busybox /bin/busybox /opt/thyron/busybox
COPY --chmod=0555 infra/test-site/id/start.sh /opt/thyron/start.sh
# The volume's mount point, owned by Keycloak's user so a new volume is too.
RUN mkdir -p /opt/keycloak/data/h2 \
 && /opt/thyron/busybox true
ENV KC_DB=dev-file \
    KC_HEALTH_ENABLED=true \
    KC_HTTP_ENABLED=true \
    KC_HTTP_PORT=8080 \
    KC_PROXY_HEADERS=xforwarded \
    KC_HOSTNAME_STRICT=true
EXPOSE 8080
ENTRYPOINT ["/opt/thyron/start.sh"]
CMD ["start", "--optimized", "--import-realm"]
