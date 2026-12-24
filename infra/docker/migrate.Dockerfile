# Migration image: PostgreSQL 16 client, the repository's migrations and the
# migration runner. Build from the repository root:
#   docker build -f infra/docker/migrate.Dockerfile -t thyron/migrate:<version> .
FROM postgres:16.6-bookworm@sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36
# The server is never started in this image; only psql is used.
COPY --chown=root:root --chmod=0555 database/migrations/ /opt/thyron/migrations/
COPY --chown=root:root --chmod=0555 infra/migrate/migrate.sh /opt/thyron/migrate.sh
# The scheduled restore test (M22, infra/k8s/components/restore-test): the restore check and its runner.
COPY --chown=root:root --chmod=0555 database/scripts/ /opt/thyron/scripts/
COPY --chown=root:root --chmod=0555 infra/migrate/restore-test.sh /opt/thyron/restore-test.sh
ENV MIGRATIONS_DIR=/opt/thyron/migrations
# The image's own postgres user (uid 999); the Job runs it non-root and read-only.
USER 999:999
ENTRYPOINT ["/opt/thyron/migrate.sh"]
