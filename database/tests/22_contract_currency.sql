-- D-25 (THYRON is global): a contract recorded without a currency takes its
-- customer's national environment's currency; there is no fixed default.
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE national.environments SET default_currency = 'GHS' WHERE id = 'e0000000-0000-0000-0000-000000000001';
SET LOCAL session_replication_role = origin;
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority)
VALUES ('a0000000-0000-0000-0000-0000000c0f01', 'a0000000-0000-0000-0000-000000000000', 'A-CUR-001', 'master_services', 'draft', 'commercial_management');
SELECT test.ok((SELECT currency FROM commercial.contracts WHERE id = 'a0000000-0000-0000-0000-0000000c0f01') = 'GHS',
               'a contract without a currency takes the national environment''s currency');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, currency)
VALUES ('a0000000-0000-0000-0000-0000000c0f02', 'a0000000-0000-0000-0000-000000000000', 'A-CUR-002', 'master_services', 'draft', 'commercial_management', 'EUR');
SELECT test.ok((SELECT currency FROM commercial.contracts WHERE id = 'a0000000-0000-0000-0000-0000000c0f02') = 'EUR',
               'a currency given in the contract is kept');
SELECT test.ok((SELECT column_default IS NULL FROM information_schema.columns
                 WHERE table_schema = 'commercial' AND table_name = 'contracts' AND column_name = 'currency'),
               'contracts have no fixed default currency');
SET LOCAL session_replication_role = replica;
UPDATE national.environments SET default_currency = NULL WHERE id = 'e0000000-0000-0000-0000-000000000001';
SET LOCAL session_replication_role = origin;
SELECT test.fails($$INSERT INTO commercial.contracts (tenant_id, reference, contract_type, status, approval_authority)
                     VALUES ('a0000000-0000-0000-0000-000000000000', 'A-CUR-003', 'master_services', 'draft', 'commercial_management')$$,
                   '23514', 'nor is USD assumed where the country has no currency: the contract is refused');
ROLLBACK;
