-- Money and capacity (migration 0036; specification 11 §5–§8, §11–§14):
-- the price catalogue, value lines and their guidance, invoices, payments,
-- credit notes, revenue recognition, the scenario model, pilots, and the
-- licence limits enforced at the point of use with usage metering.

-- ---------------------------------------------------------------- the price catalogue
BEGIN;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.ok((SELECT count(*) FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id
                 WHERE v.version_no = 1 AND v.status = 'published') = 43,
  'version 1 of the catalogue holds the 43 items of specification 11 §5–§8, published');
SELECT test.ok((SELECT min_minor = 25000000 AND max_minor = 40000000 AND currency = 'USD' FROM commercial.price_bands b
                  JOIN commercial.price_catalogue_items i ON i.id = b.item_id WHERE i.code = 'institutional_small'),
  'the small institutional band is $250,000–$400,000, stated in USD as the specification does');
SELECT test.ok((SELECT open_ended FROM commercial.price_bands b JOIN commercial.price_catalogue_items i ON i.id = b.item_id WHERE i.code = 'national_extensive'),
  'an open-ended band ($25,000,000+) is marked open-ended');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM commercial.price_bands b JOIN commercial.price_catalogue_items i ON i.id = b.item_id WHERE i.pricing_method <> 'band'),
  'negotiated and custom items (strategic agency partner, API and integration, training) carry no band');
SELECT test.ok((SELECT basis_note FROM commercial.price_catalogue_versions WHERE version_no = 1) LIKE 'Proposed opening commercial prices%',
  'the catalogue says its prices are proposed opening prices');
SELECT test.fails($$UPDATE commercial.price_bands SET min_minor = 1 WHERE item_id = (SELECT id FROM commercial.price_catalogue_items WHERE code = 'enterprise_mid')$$,
  '23514', 'a published catalogue''s bands do not change');
SELECT test.fails($$UPDATE commercial.price_catalogue_items SET name = 'Changed' WHERE code = 'enterprise_mid'$$,
  '23514', 'nor its items');
SELECT commercial.copy_price_catalogue((SELECT id FROM commercial.price_catalogue_versions WHERE version_no = 1), current_date + 30, NULL);
SELECT test.ok((SELECT count(*) FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id WHERE v.version_no = 2) = 43
               AND (SELECT status FROM commercial.price_catalogue_versions WHERE version_no = 2) = 'draft',
  'a copy is a draft version 2 with every item');
SELECT test.succeeds($$UPDATE commercial.price_bands SET min_minor = 11000000 WHERE item_id = (SELECT i.id FROM commercial.price_catalogue_items i
                         JOIN commercial.price_catalogue_versions v ON v.id = i.version_id WHERE v.version_no = 2 AND i.code = 'enterprise_mid')$$,
  'a draft''s band changes');
SELECT test.succeeds($$INSERT INTO commercial.price_bands (item_id, currency, min_minor, max_minor) SELECT i.id, 'EUR', 9000000, 27000000
                         FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id
                        WHERE v.version_no = 2 AND i.code = 'enterprise_mid'$$,
  'a band can be given in another currency');
SELECT test.fails($$INSERT INTO commercial.price_bands (item_id, currency, min_minor, max_minor) SELECT i.id, 'USD', 1, 2
                      FROM commercial.price_catalogue_items i JOIN commercial.price_catalogue_versions v ON v.id = i.version_id
                     WHERE v.version_no = 2 AND i.code = 'agency_strategic_partner'$$,
  '23514', 'a negotiated item takes no band');
SELECT commercial.publish_price_catalogue((SELECT id FROM commercial.price_catalogue_versions WHERE version_no = 2), NULL);
SELECT test.ok((SELECT effective_to FROM commercial.price_catalogue_versions WHERE version_no = 1) = current_date + 30,
  'publishing version 2 ends version 1 on the day version 2 starts');
SELECT commercial.copy_price_catalogue((SELECT id FROM commercial.price_catalogue_versions WHERE version_no = 2), current_date, NULL);
SELECT test.fails($$SELECT commercial.publish_price_catalogue((SELECT id FROM commercial.price_catalogue_versions WHERE version_no = 3), NULL)$$,
  '23514', 'a draft starting before a published version cannot be published over it');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.fails($$SELECT count(*) FROM commercial.price_bands$$, '42501', 'a customer cannot read the price catalogue');
SELECT test.fails($$SELECT count(*) FROM commercial.contract_value_lines$$, '42501', 'nor the contract''s value lines');
SELECT test.fails($$SELECT count(*) FROM billing.revenue_schedule$$, '42501', 'nor revenue recognition');
SELECT test.fails($$SELECT count(*) FROM commercial.cost_entries$$, '42501', 'nor costs');
SELECT test.fails($$SELECT count(*) FROM commercial.financial_scenarios$$, '42501', 'nor the scenario model');
ROLLBACK;

-- ---------------------------------------------------------------- value lines and guidance
BEGIN;
SET LOCAL ROLE thyron_commercial_admin;
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority, currency, term_start, term_end)
VALUES ('a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-000000000000', 'A-PERP-001', 'enterprise', 'commercial_and_legal', 'USD',
        current_date, current_date + 1095);
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      equivalent_annual_subscription_minor, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 1, 'perpetual_licence', 'Perpetual platform licence', 'EUR', 120000000, 30000000, 'on_acceptance')$$,
  '23514', 'a value line is in the contract''s currency [commercial.currency_mismatch]');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      equivalent_annual_subscription_minor, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 1, 'perpetual_licence', 'Perpetual platform licence', 'USD', 200000000, 30000000, 'on_acceptance')$$,
  '23514', 'a perpetual fee of 6.7 times the annual subscription needs a justification [commercial.justification_required]');
SELECT test.succeeds($$INSERT INTO commercial.contract_value_lines (id, tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      equivalent_annual_subscription_minor, recognition, guidance_justification)
  VALUES ('a0000000-0000-0000-0000-0000002900d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 1, 'perpetual_licence',
          'Perpetual platform licence', 'USD', 200000000, 30000000, 'on_acceptance', 'Exclusive deployment rights and a ten-year lifecycle')$$,
  'with a recorded justification it is kept');
SELECT test.ok((SELECT guidance_warnings = '{perpetual_multiple_outside_guidance}' FROM commercial.contract_value_lines WHERE id = 'a0000000-0000-0000-0000-0000002900d1'),
  'and the warning stays on the line');
UPDATE commercial.contract_value_lines SET amount_minor = 120000000, guidance_justification = NULL WHERE id = 'a0000000-0000-0000-0000-0000002900d1';
SELECT test.ok((SELECT cardinality(guidance_warnings) = 0 FROM commercial.contract_value_lines WHERE id = 'a0000000-0000-0000-0000-0000002900d1'),
  'four times the annual subscription is within the 3–5× guidance');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      service_start, service_end, base_line_id, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 2, 'maintenance', 'Year 1 maintenance', 'USD', 30000000,
          current_date, current_date + 365, 'a0000000-0000-0000-0000-0000002900d1', 'ratable')$$,
  '23514', 'maintenance at 25% of the perpetual fee needs a justification');
SELECT test.succeeds($$INSERT INTO commercial.contract_value_lines (id, tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      service_start, service_end, base_line_id, recognition)
  VALUES ('a0000000-0000-0000-0000-0000002900d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 2, 'maintenance',
          'Year 1 maintenance', 'USD', 24000000, current_date, (current_date + interval '12 months')::date, 'a0000000-0000-0000-0000-0000002900d1', 'ratable')$$,
  'maintenance at 20% is within the 18–22% guidance');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor,
                      service_start, service_end, catalogue_item_id, recognition)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 3, 'implementation', 'Enterprise implementation', 'USD', 10000000,
         current_date, current_date + 180, i.id, 'on_milestone_acceptance'
    FROM commercial.price_catalogue_items i WHERE i.code = 'impl_enterprise'$$,
  '23514', 'an implementation fee below the catalogue band needs a justification');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 3, 'module', 'Module', 'USD', 1, 'ratable')$$,
  '23514', 'a module line names its module');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor, module_code, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 3, 'module', 'Evidence', 'USD', 15000000, 'evidence', 'ratable')$$,
  '23514', 'a recurring line states its service period');
INSERT INTO commercial.contract_milestones (id, tenant_id, contract_id, sequence, name, payment_percentage, acceptance_criteria) VALUES
  ('a0000000-0000-0000-0000-0000002900e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 1, 'Design accepted', 40, 'Design signed off'),
  ('a0000000-0000-0000-0000-0000002900e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 2, 'Go-live', 50, 'Production acceptance');
SELECT test.succeeds($$INSERT INTO commercial.contract_value_lines (id, tenant_id, contract_id, line_no, category, description, currency, amount_minor, catalogue_item_id, recognition)
  SELECT 'a0000000-0000-0000-0000-0000002900d3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 3, 'implementation', 'Enterprise implementation', 'USD',
         50000000, i.id, 'on_milestone_acceptance' FROM commercial.price_catalogue_items i WHERE i.code = 'impl_enterprise'$$,
  'an implementation fee within its band is kept without justification');
SELECT test.ok((SELECT count(*) = 12 AND sum(amount_minor) = 24000000 FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d2'),
  'a ratable maintenance year is scheduled month by month, summing to the line');
SELECT test.ok((SELECT array_agg(amount_minor ORDER BY seq) = '{20000000,25000000,5000000}' FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d3'),
  'implementation is scheduled by milestone percentages (40%, 50%), the rest on delivery');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(condition = 'line_delivery') FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d1'),
  'a perpetual licence fee is recognised on delivery or acceptance');
-- Signature: value then changes only by amendment.
-- Setup only: signing itself (documents, the approval matrix, approved_by derived from the approvals) is
-- tested in 32_contract_lifecycle.sql, so this fixture step bypasses the contract's own triggers.
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE commercial.contracts SET status = 'signed', approved_by = 'Commercial and legal', signed_at = now() WHERE id = 'a0000000-0000-0000-0000-0000002900c1';
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.fails($$UPDATE commercial.contract_value_lines SET amount_minor = 1 WHERE id = 'a0000000-0000-0000-0000-0000002900d3'$$,
  '23514', 'a signed contract''s value lines change only by amendment');
SELECT test.fails($$INSERT INTO commercial.contract_value_lines (tenant_id, contract_id, line_no, category, description, currency, amount_minor, recognition)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 9, 'training', 'Training', 'USD', 1000000, 'on_acceptance')$$,
  '23514', 'and new lines come with an amendment');
-- A draft amendment (numbered and recorded by the database; its approval is tested in 32_contract_lifecycle.sql).
INSERT INTO commercial.contract_amendments (id, contract_id, effective_at, summary)
VALUES ('a0000000-0000-0000-0000-0000002900a1', 'a0000000-0000-0000-0000-0000002900c1', current_date, 'Adds training');
SELECT test.succeeds($$INSERT INTO commercial.contract_value_lines (id, tenant_id, contract_id, line_no, category, description, currency, amount_minor, recognition, amendment_id)
  VALUES ('a0000000-0000-0000-0000-0000002900d4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 9, 'training', 'Training', 'USD', 1000000,
          'on_acceptance', 'a0000000-0000-0000-0000-0000002900a1')$$,
  'a line added by amendment is kept');

-- ---------------------------------------------------------------- invoices, payments, credit notes
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, value_line_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-0000002900d2', 'maintenance', 30000000, 'USD', current_date + 30)$$,
  '23514', 'an invoice cannot exceed what its value line holds [billing.exceeds_value_line]');
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, value_line_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-0000002900d2', 'licence', 1000, 'USD', current_date + 30)$$,
  '23514', 'a maintenance line is invoiced as maintenance');
SELECT test.fails($$INSERT INTO billing.invoices (tenant_id, contract_id, value_line_id, milestone_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-0000002900d3', 'a0000000-0000-0000-0000-0000002900e1',
          'implementation', 20000000, 'USD', current_date + 30)$$,
  '23514', 'an unaccepted milestone is still not invoiced (0004)');
INSERT INTO billing.invoices (id, tenant_id, contract_id, value_line_id, invoice_type, amount_minor, tax_minor, currency, due_at)
VALUES ('a0000000-0000-0000-0000-0000002900f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-0000002900d2',
        'maintenance', 12000000, 0, 'USD', current_date - 1);
SELECT test.ok((SELECT invoice_number ~ '^INV-[0-9]{6}$' FROM billing.invoices WHERE id = 'a0000000-0000-0000-0000-0000002900f1'), 'an issued invoice is numbered');
SELECT test.ok((SELECT standing = 'overdue' AND days_overdue = 1 FROM billing.invoice_balances WHERE id = 'a0000000-0000-0000-0000-0000002900f1'),
  'an unpaid invoice past its due date is overdue');
SELECT test.fails($$UPDATE billing.invoices SET amount_minor = 1 WHERE id = 'a0000000-0000-0000-0000-0000002900f1'$$,
  '23514', 'an issued invoice is corrected by a credit note, not changed');
SELECT test.fails($$INSERT INTO billing.payments (tenant_id, invoice_id, amount_minor, currency)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900f1', 1000, 'EUR')$$,
  '23514', 'a payment is in the invoice''s currency');
SELECT test.fails($$INSERT INTO billing.payments (tenant_id, invoice_id, amount_minor, currency)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900f1', 12000001, 'USD')$$,
  '23514', 'a payment cannot exceed the balance [billing.exceeds_balance]');
INSERT INTO billing.payments (tenant_id, invoice_id, amount_minor, currency, reference)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900f1', 10000000, 'USD', 'Bank transfer 1');
INSERT INTO billing.credit_notes (tenant_id, invoice_id, amount_minor, currency, reason)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900f1', 2000000, 'USD', 'Service credit for March');
SELECT test.ok((SELECT status = 'paid' FROM billing.invoices WHERE id = 'a0000000-0000-0000-0000-0000002900f1'),
  'payment and credit note together settle the invoice, which becomes paid');
SELECT test.ok((SELECT credit_note_number ~ '^CN-[0-9]{6}$' FROM billing.credit_notes WHERE invoice_id = 'a0000000-0000-0000-0000-0000002900f1'), 'a credit note is numbered');
SELECT test.succeeds($$INSERT INTO billing.invoices (tenant_id, contract_id, value_line_id, invoice_type, amount_minor, currency, due_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002900c1', 'a0000000-0000-0000-0000-0000002900d2', 'maintenance', 14000000, 'USD', current_date + 30)$$,
  'what a credit note took off the line can be invoiced again');

-- ---------------------------------------------------------------- recognition and the four figures
SELECT test.fails($$SELECT billing.recognise_revenue((SELECT id FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d2' AND seq = 1), current_date, NULL)$$,
  '23514', 'a month of maintenance is not recognised before it ends [billing.recognition_condition_unmet]');
SELECT test.fails($$SELECT billing.recognise_revenue((SELECT id FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d1'), current_date, NULL)$$,
  '23514', 'a perpetual fee is not recognised before delivery');
UPDATE commercial.contract_value_lines SET delivered_on = current_date WHERE id = 'a0000000-0000-0000-0000-0000002900d1';
SELECT test.succeeds($$SELECT billing.recognise_revenue((SELECT id FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d1'), current_date, NULL)$$,
  'once delivered, it is recognised');
SELECT test.fails($$SELECT billing.recognise_revenue((SELECT id FROM billing.revenue_schedule WHERE value_line_id = 'a0000000-0000-0000-0000-0000002900d1'), current_date + 1, NULL)$$,
  '23514', 'revenue is never recognised in advance');
SELECT test.ok((SELECT contracted_minor = 120000000 + 24000000 + 50000000 + 1000000 AND recognised_minor = 120000000
                       AND invoiced_minor = 12000000 - 2000000 + 14000000 AND collected_minor = 10000000
                       AND backlog_minor = contracted_minor - recognised_minor AND outstanding_minor = 14000000
                  FROM commercial.contract_financials WHERE contract_id = 'a0000000-0000-0000-0000-0000002900c1'),
  'contracted, recognised, invoiced and collected are four separate figures; backlog is contracted less recognised');
SELECT test.fails($$SELECT billing.build_revenue_schedule('a0000000-0000-0000-0000-0000002900d1')$$,
  '23514', 'a schedule with recognised revenue is not rebuilt');
ROLLBACK;

-- ---------------------------------------------------------------- the scenario model and pilots
BEGIN;
SET LOCAL ROLE thyron_commercial_admin;
SELECT test.ok((SELECT array_agg(t ORDER BY code) = '{97,42,171}'::numeric[] FROM (
                  SELECT scenario_code AS code, sum(recurring_licensing_minor + implementation_minor + managed_operations_minor + unallocated_revenue_minor) / 100000000.0 AS t
                    FROM commercial.scenario_years GROUP BY scenario_code) x),
  'the seeded scenarios add up to the specification''s five-year totals: base 97, conservative 42, expansion 171 (USD millions)');
SELECT test.ok((SELECT array_agg(round((r * gm / 100 - ox) / 100000000.0, 2) ORDER BY year) = '{-2.00,-1.05,2.20,6.01,12.00}'::numeric[] FROM (
                  SELECT year, recurring_licensing_minor + implementation_minor + managed_operations_minor AS r, gross_margin_pct AS gm, operating_expenses_minor AS ox
                    FROM commercial.scenario_years WHERE scenario_code = 'base') x),
  'the base case reproduces the §12.2 illustrative EBITDA');
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority, currency)
VALUES ('a0000000-0000-0000-0000-0000002901c1', 'a0000000-0000-0000-0000-000000000000', 'A-PILOT-001', 'pilot', 'commercial_management', 'USD'),
       ('a0000000-0000-0000-0000-0000002901c2', 'a0000000-0000-0000-0000-000000000000', 'A-ENT-002', 'enterprise', 'commercial_and_legal', 'USD');
SELECT test.fails($$INSERT INTO commercial.pilots (tenant_id, contract_id, use_cases, data_access_limits, period_start, period_end, procurement_route, no_commitment_statement)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002901c2', '{Media monitoring}', 'Public sources only', current_date, current_date + 90,
          'Open tender after evaluation', 'This pilot implies no commitment to a national contract')$$,
  '23514', 'a pilot record is kept under a pilot contract');
INSERT INTO commercial.pilots (id, tenant_id, contract_id, use_cases, data_access_limits, modules, period_start, period_end, evaluator, independent_evaluation,
                               procurement_route, no_commitment_statement)
VALUES ('a0000000-0000-0000-0000-0000002901d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002901c1', '{Media monitoring,Incident coordination}',
        'Public sources only; no personal data beyond public posts', '{media_monitoring,incident}', current_date, current_date + 90, 'National ICT authority', true,
        'Open tender after evaluation', 'This pilot implies no commitment to a national contract');
SELECT test.fails($$UPDATE commercial.pilots SET status = 'concluded', result = 'met', evaluation_summary = 'All targets met', decision = 'end',
                      decision_reason = 'Budget not available', decided_at = now() WHERE id = 'a0000000-0000-0000-0000-0000002901d1'$$,
  '23514', 'a pilot is decided against measurable criteria');
INSERT INTO commercial.pilot_criteria (tenant_id, pilot_id, criterion, measure, target)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000002901d1', 'Alert latency', 'Median minutes from publication to alert', '15');
SELECT test.fails($$UPDATE commercial.pilots SET status = 'concluded', result = 'met', evaluation_summary = 'All targets met', decision = 'end',
                      decision_reason = 'Budget not available', decided_at = now() WHERE id = 'a0000000-0000-0000-0000-0000002901d1'$$,
  '23514', 'every criterion is measured before the decision');
UPDATE commercial.pilot_criteria SET measured_result = '11', met = true, measured_at = now() WHERE pilot_id = 'a0000000-0000-0000-0000-0000002901d1';
SELECT test.fails($$UPDATE commercial.pilots SET status = 'concluded', result = 'met', evaluation_summary = 'All targets met', decision = 'convert',
                      decision_reason = 'Proceed to procurement', decided_at = now() WHERE id = 'a0000000-0000-0000-0000-0000002901d1'$$,
  '23514', 'a conversion names the contract it converts to');
SELECT test.succeeds($$UPDATE commercial.pilots SET status = 'concluded', result = 'met', evaluation_summary = 'All targets met', decision = 'convert',
                      decision_reason = 'Proceed to procurement', decided_at = now(), successor_contract_id = 'a0000000-0000-0000-0000-0000002901c2'
                      WHERE id = 'a0000000-0000-0000-0000-0000002901d1'$$,
  'a measured pilot converts to the successor contract');
SELECT test.fails($$UPDATE commercial.pilot_criteria SET target = '10' WHERE pilot_id = 'a0000000-0000-0000-0000-0000002901d1'$$,
  '23514', 'a concluded pilot does not change');
ROLLBACK;

-- ---------------------------------------------------------------- capacity and metering
BEGIN;
SET LOCAL ROLE thyron_commercial_admin;
INSERT INTO commercial.licence_entitlements (licence_id, tenant_id, jurisdictions, environments, institutional_users, connected_accounts, api_requests_per_minute,
                                             data_limits, deployment_model, support_entitlement, audit_rights)
VALUES ('a0000000-0000-0000-0000-0000000e0001', 'a0000000-0000-0000-0000-000000000000', '{ZZ}', 1, 5, 1, 120,
        '{"storage_gb": 0.000002, "ai_tokens_per_month": 1000}', 'vendor_operated', 'Business hours', 'Annual audit');
INSERT INTO commercial.usage_limits (tenant_id, licence_id, metric, period, contracted_limit, alert_threshold_pct, hard_limit)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'api_requests', 'month', 100000, 75, false);
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok((SELECT used = 4 AND contracted_limit = 5 AND NOT limit_reached AND alert FROM commercial.capacity_status('a0000000-0000-0000-0000-000000000000')
                 WHERE metric = 'institutional_users'),
  'four of five licensed users are in use: past the 80% alert threshold, not at the limit');
SELECT test.ok((SELECT count(*) FROM commercial.usage_status WHERE metric IN ('institutional_users', 'connected_accounts', 'storage_gb', 'ai_tokens', 'api_requests')) = 5,
  'usage_status lists every limit in force: terms, data limits and usage limits');
SELECT test.ok(commercial.api_rate_limit('a0000000-0000-0000-0000-000000000000') = 120, 'the API rate comes from the licence terms');
SELECT test.ok(commercial.api_rate_limit('b0000000-0000-0000-0000-000000000000') IS NULL, 'a customer without terms has no licensed rate (the API''s configured rate applies)');
-- Invitations and memberships as the customer's owner would make them (the triggers apply to every role).
RESET ROLE;
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, invited_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'fifth@a.test', 'contract_manager', repeat('a', 64), '11111111-0000-0000-0000-000000000002')$$,
  'a fifth person can be invited');
SELECT test.ok((SELECT quantity = 5 AND source = 'invitation' FROM commercial.usage_records WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000'
                 AND metric = 'institutional_users' ORDER BY id DESC LIMIT 1),
  'the invitation is metered: the new total of users is a usage record');
SELECT test.fails($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, invited_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'sixth@a.test', 'contract_manager', repeat('b', 64), '11111111-0000-0000-0000-000000000002')$$,
  '23514', 'a sixth is refused: the licence allows five users [commercial.licence_limit_reached]');
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, invited_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'author@a.test', 'contract_manager', repeat('c', 64), '11111111-0000-0000-0000-000000000002')$$,
  'a further role for an existing member takes no seat');
RESET ROLE;
SELECT test.succeeds($$SELECT * FROM identity.accept_invitation(repeat('a', 64), 'idp|fifth', 'fifth@a.test', 'Fifth')$$,
  'the fifth person accepts: the seat their invitation held');
SELECT test.ok((SELECT used = 5 AND limit_reached FROM commercial.capacity_status('a0000000-0000-0000-0000-000000000000') WHERE metric = 'institutional_users'),
  'five of five users are in use');
UPDATE identity.memberships SET status = 'suspended' WHERE user_id = '11111111-0000-0000-0000-000000000004';
UPDATE identity.invitations SET status = 'revoked' WHERE email = 'author@a.test';
SELECT test.succeeds($$INSERT INTO identity.invitations (tenant_id, email, role_code, token_sha256, invited_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'sixth@a.test', 'contract_manager', repeat('d', 64), '11111111-0000-0000-0000-000000000002')$$,
  'a suspended member frees a seat for someone else');
SELECT test.fails($$UPDATE identity.memberships SET status = 'active' WHERE user_id = '11111111-0000-0000-0000-000000000004'$$,
  '23514', 'and cannot come back while every seat is taken');
-- Connected accounts: one licensed, one connected (fixture).
SELECT test.fails($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity, connection_status)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', p.id, 'ext-29', 'Second', 'channel', 'Second (official)', 'connected'
    FROM global.platforms p ORDER BY p.code LIMIT 1$$,
  '23514', 'a second connected account is refused: the licence allows one');
SELECT test.succeeds($$INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', p.id, 'ext-29', 'Second', 'channel', 'Second (official)'
    FROM global.platforms p ORDER BY p.code LIMIT 1$$,
  'it can be registered, not connected');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok(commercial.assert_capacity('a0000000-0000-0000-0000-000000000000', 'storage_gb', 0.0000017) = 'warning',
  'storage within the data limit, past its alert threshold, is a warning');
SELECT test.fails($$SELECT commercial.assert_capacity('a0000000-0000-0000-0000-000000000000', 'storage_gb', 0.000003)$$,
  '23514', 'storage past the data limit is refused');
SELECT test.ok(commercial.assert_capacity('a0000000-0000-0000-0000-000000000000', 'api_requests', 999999) = 'warning',
  'a soft usage limit warns but never refuses');
SELECT test.fails($$SELECT commercial.assert_capacity('b0000000-0000-0000-0000-000000000000', 'storage_gb', 1000)$$,
  '42501', 'a customer checks only its own capacity');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM commercial.capacity_status('b0000000-0000-0000-0000-000000000000')), 'and reads only its own');
SELECT test.ok(commercial.assert_capacity('a0000000-0000-0000-0000-000000000000', 'video_minutes', 1000) = 'unlimited',
  'without a limit, nothing is refused');
INSERT INTO commercial.usage_records (tenant_id, metric, quantity, source) VALUES ('a0000000-0000-0000-0000-000000000000', 'ai_tokens', 1000, 'ai_gateway');
SELECT test.fails($$SELECT commercial.assert_capacity('a0000000-0000-0000-0000-000000000000', 'ai_tokens', 0)$$,
  '23514', 'when the month''s AI tokens are spent, no new AI work starts');
SELECT test.fails($$UPDATE commercial.usage_records SET quantity = 0 WHERE metric = 'ai_tokens'$$, '42501', 'usage records are append-only');
SELECT test.ok((SELECT count(*) FROM commercial.usage_records WHERE tenant_id = 'b0000000-0000-0000-0000-000000000000') = 0, 'nor reads another tenant''s usage');
SELECT test.fails($$INSERT INTO commercial.usage_records (tenant_id, metric, quantity) VALUES ('b0000000-0000-0000-0000-000000000000', 'ai_tokens', 1)$$,
  '42501', 'the API meters only its own tenant');
SELECT test.ok((SELECT allowed AND used = 1 FROM security.api_rate_take('a0000000-0000-0000-0000-000000000000', 2)), 'the first request of the minute fits');
SELECT test.ok((SELECT allowed FROM security.api_rate_take('a0000000-0000-0000-0000-000000000000', 2)), 'the second fits');
SELECT test.ok((SELECT NOT allowed AND used = 3 AND reset_seconds BETWEEN 1 AND 60 FROM security.api_rate_take('a0000000-0000-0000-0000-000000000000', 2)),
  'the third is over the rate, with the seconds until the window resets');
ROLLBACK;

-- AI tokens recorded by the AI gateway are metered.
BEGIN;
SELECT test.ok(EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_meter_usage' AND tgrelid = 'ai.execution_logs'::regclass),
  'every AI step''s tokens are written to usage_records');
ROLLBACK;
