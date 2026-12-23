-- THYRON efficiency test environment (M17): after the multi-country seed.
-- Synthetic data only. Run by setup.sh as the superuser, with psql variables
-- ai_region and the environment variable EFF_WORKER_PASSWORD.

-- Query statistics for the report (shared_preload_libraries in compose.yaml).
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- The workers' own login, a member of thyron_worker only (as in production).
\getenv worker_password EFF_WORKER_PASSWORD
SELECT format('CREATE ROLE thyron_eff_worker LOGIN PASSWORD %L IN ROLE thyron_worker', :'worker_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_eff_worker') \gexec
\unset worker_password

-- The synthetic countries allow AI processing in the environment's AI region
-- (the synthetic model's location label), past the configuration-change
-- reviews that other tests cover, as the seed does.
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE national.environments SET ai_processing_regions = ARRAY[:'ai_region']
 WHERE name LIKE 'Load country % national';
COMMIT;
