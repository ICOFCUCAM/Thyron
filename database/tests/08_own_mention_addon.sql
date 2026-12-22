-- Owner decision D-14: political organisations stay barred from monitoring by
-- default; THYRON platform administration can switch on a paid, limited
-- own-mention monitoring add-on, before or during deployment, and off again.
BEGIN;
-- A vetted, active political organisation with a licence and a workspace.
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status, vetting_level, vetted_by, vetted_at)
VALUES ('c2000000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'political_organisation',
        'institutional', 'Party Q', 'active', 'enhanced', 'Compliance and legal', now());
INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, status)
VALUES ('c2000000-0000-0000-0000-0000000000c1', 'c2000000-0000-0000-0000-000000000000', 'political_organisation', 'Party Q', 'active');
INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name)
VALUES ('c2000000-0000-0000-0000-00000000c001', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000000c1', 'Press office');
INSERT INTO identity.users (id, external_identity_id, email) VALUES
  ('33333333-0000-0000-0000-000000000001', 'idp|q-press', 'press@q.test'),
  ('33333333-0000-0000-0000-000000000002', 'idp|q-compliance', 'compliance@q.test');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('c2000000-0000-0000-0000-000000000000', '33333333-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-00000000c001', 'client_admin');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at)
VALUES ('c2000000-0000-0000-0000-0000000c0001', 'c2000000-0000-0000-0000-000000000000', 'Q-1', 'enterprise', 'active',
        'commercial_and_legal', 'Commercial and legal', now());
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
VALUES ('c2000000-0000-0000-0000-0000000e0001', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000c0001',
        'subscription', 'institutional', 'Party Q', 12, current_date - 1, (current_date - 1 + interval '12 months')::date);

-- Default: the full bar holds and the add-on is off.
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code, charge_minor, charge_currency, charge_period)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000e0001', 'own_mention_monitoring', 250000, 'USD', 'monthly')$$,
  '42501', 'by default the add-on cannot be sold: THYRON admin has not switched it on');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000e0001', 'media_monitoring')$$,
  '42501', 'full media monitoring stays barred');

-- Only THYRON platform administration can tick the box.
SELECT test.as_actor('thyron_app', 'c2000000-0000-0000-0000-000000000000', NULL, '33333333-0000-0000-0000-000000000001', 'tenant');
SELECT test.fails($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'own_mention_monitoring', 'self', 'we want it')$$,
  '42501', 'a customer cannot switch the add-on on for itself');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT test.succeeds($$INSERT INTO commercial.platform_addon_approvals (id, tenant_id, module_code, approved_by, reason)
  VALUES ('c2000000-0000-0000-0000-0000000a0001', 'c2000000-0000-0000-0000-000000000000', 'own_mention_monitoring',
          'THYRON admin: J. Operator', 'Pre-deployment approval after enhanced vetting')$$,
  'THYRON platform administration switches the add-on on');
SELECT test.fails($$INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'own_mention_monitoring', 'x', 'duplicate')$$,
  '23505', 'there is at most one active switch per customer and add-on');
RESET ROLE;

-- It is charged extra.
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000e0001', 'own_mention_monitoring')$$,
  '23514', 'the add-on cannot be entitled without stating its extra charge');
SELECT test.succeeds($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code, charge_minor, charge_currency, charge_period)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-0000000e0001', 'own_mention_monitoring', 250000, 'USD', 'monthly')$$,
  'once switched on, the add-on is entitled with its charge');
SELECT test.fails($$INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code, charge_minor, charge_currency, charge_period)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'own_mention_monitoring', 1, 'USD', 'monthly')$$,
  '42501', 'the add-on exists only for political organisations');

-- Limited: only approved own terms, never other individuals.
SELECT test.as_actor('thyron_app', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', '33333333-0000-0000-0000-000000000001');
INSERT INTO intelligence.own_mention_terms (id, tenant_id, workspace_id, term, term_type, created_by) VALUES
  ('c2000000-0000-0000-0000-0000000f0001', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Party Q', 'organisation_name', '33333333-0000-0000-0000-000000000001'),
  ('c2000000-0000-0000-0000-0000000f0002', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Jane Candidate', 'candidate_name', '33333333-0000-0000-0000-000000000001');
SELECT test.fails($$UPDATE intelligence.own_mention_terms SET status = 'approved', approved_by = created_by, approved_at = now()
  WHERE id = 'c2000000-0000-0000-0000-0000000f0001'$$, '23514', 'a term cannot be approved by the person who added it');
SELECT test.fails($$UPDATE intelligence.own_mention_terms SET status = 'approved', approved_by = '33333333-0000-0000-0000-000000000002', approved_at = now()
  WHERE id = 'c2000000-0000-0000-0000-0000000f0002'$$, '23514', 'a candidate name needs recorded consent');
UPDATE intelligence.own_mention_terms SET status = 'approved', approved_by = '33333333-0000-0000-0000-000000000002', approved_at = now()
 WHERE id = 'c2000000-0000-0000-0000-0000000f0001';
SELECT test.ok(security.module_enabled('own_mention_monitoring'), 'the add-on is enabled');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, status, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring', 'Coverage',
          '{"term_ids": ["c2000000-0000-0000-0000-0000000f0001"], "keywords": ["opponent"]}', now() + interval '7 days', 'draft',
          '33333333-0000-0000-0000-000000000001')$$,
  '23514', 'free-text searches (for example for an opponent) are refused');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, status, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring', 'Coverage',
          '{"term_ids": ["c2000000-0000-0000-0000-0000000f0002"]}', now() + interval '7 days', 'draft', '33333333-0000-0000-0000-000000000001')$$,
  '42501', 'an unapproved term cannot be searched');
SELECT test.fails($$INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, authorisation_id, ends_at, status, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring', 'Coverage',
          '{"term_ids": ["c2000000-0000-0000-0000-0000000f0001"]}', true, NULL, now() + interval '7 days', 'draft', '33333333-0000-0000-0000-000000000001')$$,
  '42501', 'the add-on can never target individuals');
SELECT test.succeeds($$INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, status, created_by)
  VALUES ('c2000000-0000-0000-0000-0000000d0001', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring',
          'Coverage of our announcements', '{"term_ids": ["c2000000-0000-0000-0000-0000000f0001"]}', now() + interval '7 days', 'draft',
          '33333333-0000-0000-0000-000000000001')$$,
  'a draft task on the organisation''s own approved name is created');
SELECT test.succeeds($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'c2000000-0000-0000-0000-0000000d0001'$$,
  'monitoring of the organisation''s own approved name is activated');
-- Owner instruction (0012): coverage of the organisation's own communications.
RESET ROLE;
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, status) VALUES
  ('c2000000-0000-0000-0000-00000000aa01', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'press_release', 'c2000000-0000-0000-0000-0000000000c1', 'published'),
  ('c2000000-0000-0000-0000-00000000aa02', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'press_release', 'c2000000-0000-0000-0000-0000000000c1', 'draft');
SELECT test.as_actor('thyron_app', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', '33333333-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO intelligence.own_mention_terms (tenant_id, workspace_id, term, term_type, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Budget statement', 'own_publication', '33333333-0000-0000-0000-000000000001')$$,
  '23514', 'an own-publication term must name the published item');
SELECT test.fails($$INSERT INTO intelligence.own_mention_terms (tenant_id, workspace_id, term, term_type, source_asset_id, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Draft statement', 'own_publication',
          'c2000000-0000-0000-0000-00000000aa02', '33333333-0000-0000-0000-000000000001')$$,
  '42501', 'an unpublished item cannot be monitored');
SELECT test.fails($$INSERT INTO intelligence.own_mention_terms (tenant_id, workspace_id, term, term_type, source_asset_id, created_by)
  VALUES ('c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Someone else''s release', 'own_publication',
          'a0000000-0000-0000-0000-00000000c001', '33333333-0000-0000-0000-000000000001')$$,
  '42501', 'another tenant''s material cannot be monitored');
SELECT test.succeeds($$INSERT INTO intelligence.own_mention_terms (id, tenant_id, workspace_id, term, term_type, source_asset_id, created_by)
  VALUES ('c2000000-0000-0000-0000-0000000f0003', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'Budget statement',
          'own_publication', 'c2000000-0000-0000-0000-00000000aa01', '33333333-0000-0000-0000-000000000001')$$,
  'the organisation''s own published press release can be added');
UPDATE intelligence.own_mention_terms SET status = 'approved', approved_by = '33333333-0000-0000-0000-000000000002', approved_at = now()
 WHERE id = 'c2000000-0000-0000-0000-0000000f0003';
INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, ends_at, created_by) VALUES
  ('c2000000-0000-0000-0000-0000000d0002', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring',
   'Coverage of our budget statement', '{"term_ids": ["c2000000-0000-0000-0000-0000000f0003"]}', now() + interval '7 days', '33333333-0000-0000-0000-000000000001'),
  ('c2000000-0000-0000-0000-0000000d0003', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', 'own_mention_monitoring',
   'Coverage of our next statement', '{"term_ids": ["c2000000-0000-0000-0000-0000000f0003"]}', now() + interval '7 days', '33333333-0000-0000-0000-000000000001');
SELECT test.succeeds($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'c2000000-0000-0000-0000-0000000d0002'$$,
  'coverage of the organisation''s own communication can be monitored');
RESET ROLE;

-- Switching it off in the admin section, even during deployment, stops it at once.
SET LOCAL ROLE thyron_platform_admin;
UPDATE commercial.platform_addon_approvals SET revoked_at = now(), revoked_by = 'THYRON admin: J. Operator', revoke_reason = 'Customer request'
 WHERE id = 'c2000000-0000-0000-0000-0000000a0001';
RESET ROLE;
SELECT test.as_actor('thyron_app', 'c2000000-0000-0000-0000-000000000000', 'c2000000-0000-0000-0000-00000000c001', '33333333-0000-0000-0000-000000000001');
SELECT test.ok(NOT security.module_enabled('own_mention_monitoring'), 'after the admin switches it off, the add-on is disabled immediately');
SELECT test.fails($$UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'c2000000-0000-0000-0000-0000000d0003'$$,
  '42501', 'and no new collection can start');
ROLLBACK;
