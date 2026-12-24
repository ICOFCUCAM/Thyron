-- THYRON database migration 0071: contracts and invoices localised per
-- country, and the customer's billing view (milestone M22, workstream E,
-- D-45; premium upgrade review items 240, 241).
--
--   * global.invoice_country_configs: per country (and, where one national
--     environment differs, per environment) the invoicing legal entity, its
--     tax identifiers, the tax rules (rate per invoice type), the invoice
--     numbering, the wording an invoice and a contract must carry and their
--     language, and the currencies an invoice may be issued in. Versioned;
--     a draft is recorded by THYRON commercial administration and approved
--     by another person who names the counsel and the accountant who
--     confirmed it. An approved version is fixed (only its counter moves).
--   * Issuing an invoice (billing.invoices) needs the approved configuration
--     of the customer's country: without one it is refused
--     (`billing.country_config_required`); there is no default country, tax
--     or currency. The invoice takes its number from the configuration, its
--     tax from the configuration's rules, and keeps a snapshot of the legal
--     entity, identifiers and wording it was issued under.
--   * Uganda (the first launch country, D-32) is recorded as an example
--     draft, marked "to be confirmed by counsel and an accountant": it is
--     not used until it is approved.
--   * The customer's billing view: its invoices with their balances, its
--     payments and credit notes, read by the tenant owner and contract
--     managers through the application role. No catalogue prices are ever
--     readable by a customer (migration 0036).

SET ROLE thyron_owner;

CREATE TABLE global.invoice_country_configs (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    country_code            char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    -- NULL: every national environment of the country; set: that environment only (it takes precedence).
    national_environment_id uuid REFERENCES national.environments(id),
    version                 integer NOT NULL CHECK (version >= 1),
    status                  text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    -- {"name": "...", "address": "...", "registration_number": "..."}
    legal_entity            jsonb NOT NULL CHECK (jsonb_typeof(legal_entity) = 'object' AND length(legal_entity ->> 'name') BETWEEN 2 AND 300),
    -- [{"scheme": "TIN", "value": "..."}]
    tax_identifiers         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tax_identifiers) = 'array'),
    -- [{"code": "vat", "label": "VAT", "rate_pct": 18, "applies_to": ["licence", ...]}]
    tax_rules               jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tax_rules) = 'array'),
    invoice_language        text NOT NULL CHECK (invoice_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    -- {"title": "Tax invoice", "lines": ["...", ...]}: printed on every invoice, in invoice_language.
    invoice_wording         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(invoice_wording) = 'object'),
    contract_language       text CHECK (contract_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    contract_wording        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(contract_wording) = 'object'),
    currencies              char(3)[] NOT NULL CHECK (cardinality(currencies) BETWEEN 1 AND 5),
    number_prefix           text NOT NULL CHECK (number_prefix ~ '^[A-Z][A-Z0-9-]{0,15}$'),
    number_padding          smallint NOT NULL DEFAULT 6 CHECK (number_padding BETWEEN 4 AND 10),
    next_number             bigint NOT NULL DEFAULT 1 CHECK (next_number >= 1),
    confirmation_note       text CHECK (length(confirmation_note) BETWEEN 5 AND 1000),
    counsel_confirmed_by    text CHECK (length(btrim(counsel_confirmed_by)) BETWEEN 2 AND 200),
    accountant_confirmed_by text CHECK (length(btrim(accountant_confirmed_by)) BETWEEN 2 AND 200),
    recorded_by             uuid REFERENCES global.platform_operators(id),
    created_at              timestamptz NOT NULL DEFAULT now(),
    approved_by             uuid REFERENCES global.platform_operators(id),
    approved_at             timestamptz,
    retired_at              timestamptz,
    UNIQUE (country_code, national_environment_id, version),
    CHECK ((status = 'draft') = (approved_at IS NULL)),
    CHECK (status = 'draft' OR (approved_by IS NOT NULL AND counsel_confirmed_by IS NOT NULL AND accountant_confirmed_by IS NOT NULL)),
    CHECK ((status = 'retired') = (retired_at IS NOT NULL))
);
CREATE UNIQUE INDEX invoice_country_configs_one_approved ON global.invoice_country_configs
  (country_code, COALESCE(national_environment_id, '00000000-0000-0000-0000-000000000000')) WHERE status = 'approved';

CREATE FUNCTION global.check_invoice_country_config() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; r jsonb; prev global.invoice_country_configs;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'country configurations are retired, never deleted' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_fixed';
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(NEW.tax_rules) LOOP
    IF r ->> 'code' !~ '^[a-z][a-z0-9_]{1,30}$' OR length(r ->> 'label') NOT BETWEEN 1 AND 100 OR (r ->> 'rate_pct') !~ '^[0-9]{1,2}(\.[0-9]{1,4})?$'
       OR jsonb_typeof(r -> 'applies_to') <> 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(r -> 'applies_to') t
                   WHERE t NOT IN ('licence', 'maintenance', 'module', 'implementation', 'managed_service', 'usage', 'infrastructure', 'training')) THEN
      RAISE EXCEPTION 'a tax rule has a code, a label, a rate (percent) and the invoice types it applies to' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_invalid';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM unnest(NEW.currencies) c WHERE c !~ '^[A-Z]{3}$') THEN
    RAISE EXCEPTION 'currencies are ISO 4217 codes' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_invalid';
  END IF;
  IF EXISTS (SELECT 1 FROM global.invoice_country_configs x WHERE x.number_prefix = NEW.number_prefix AND x.country_code <> NEW.country_code) THEN
    RAISE EXCEPTION 'another country numbers its invoices with this prefix' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_invalid';
  END IF;
  IF NEW.national_environment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM national.environments e JOIN global.countries c ON c.id = e.country_id
       WHERE e.id = NEW.national_environment_id AND c.iso_code = NEW.country_code) THEN
    RAISE EXCEPTION 'the national environment belongs to another country' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_invalid';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a configuration is recorded as a draft and approved by another person' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_approval';
    END IF;
    NEW.recorded_by := COALESCE(actor, NEW.recorded_by);
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' THEN
    -- Approved: only the counter moves (an invoice issued) and it may be retired.
    IF (NEW.country_code, NEW.national_environment_id, NEW.version, NEW.legal_entity, NEW.tax_identifiers, NEW.tax_rules, NEW.invoice_language,
        NEW.invoice_wording, NEW.contract_language, NEW.contract_wording, NEW.currencies, NEW.number_prefix, NEW.number_padding, NEW.counsel_confirmed_by,
        NEW.accountant_confirmed_by, NEW.approved_by, NEW.approved_at, NEW.recorded_by)
       IS DISTINCT FROM (OLD.country_code, OLD.national_environment_id, OLD.version, OLD.legal_entity, OLD.tax_identifiers, OLD.tax_rules, OLD.invoice_language,
        OLD.invoice_wording, OLD.contract_language, OLD.contract_wording, OLD.currencies, OLD.number_prefix, OLD.number_padding, OLD.counsel_confirmed_by,
        OLD.accountant_confirmed_by, OLD.approved_by, OLD.approved_at, OLD.recorded_by)
       OR NEW.next_number < OLD.next_number OR (OLD.status = 'retired' AND NEW.status <> 'retired') OR NEW.status = 'draft' THEN
      RAISE EXCEPTION 'an approved country configuration is fixed: record a new version' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_fixed';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'approved' THEN
    IF actor IS NULL OR actor IS NOT DISTINCT FROM NEW.recorded_by THEN
      RAISE EXCEPTION 'a country configuration is approved by someone other than who recorded it' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_approval';
    END IF;
    IF NEW.counsel_confirmed_by IS NULL OR NEW.accountant_confirmed_by IS NULL THEN
      RAISE EXCEPTION 'the approval names the counsel and the accountant who confirmed the configuration' USING ERRCODE = 'check_violation', HINT = 'billing.country_config_approval';
    END IF;
    NEW.approved_by := actor; NEW.approved_at := now();
    -- The approved version replaces the one before it; the numbering continues.
    SELECT * INTO prev FROM global.invoice_country_configs x WHERE x.country_code = NEW.country_code
       AND x.national_environment_id IS NOT DISTINCT FROM NEW.national_environment_id AND x.status = 'approved' AND x.id <> NEW.id FOR UPDATE;
    IF prev.id IS NOT NULL THEN
      UPDATE global.invoice_country_configs SET status = 'retired', retired_at = now() WHERE id = prev.id;
      IF prev.number_prefix = NEW.number_prefix THEN NEW.next_number := GREATEST(NEW.next_number, prev.next_number); END IF;
    END IF;
  ELSIF NEW.status = 'retired' THEN
    NEW.retired_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_country_configs_rules BEFORE INSERT OR UPDATE OR DELETE ON global.invoice_country_configs
  FOR EACH ROW EXECUTE FUNCTION global.check_invoice_country_config();

ALTER TABLE global.invoice_country_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE global.invoice_country_configs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON global.invoice_country_configs FROM PUBLIC;
CREATE POLICY commercial_admin_all ON global.invoice_country_configs FOR ALL TO thyron_commercial_admin USING (true) WITH CHECK (true);
CREATE POLICY owner_all ON global.invoice_country_configs FOR ALL TO thyron_owner USING (true) WITH CHECK (true);
-- Customers read the approved configurations their invoices were issued under (no secrets in them).
CREATE POLICY approved_read ON global.invoice_country_configs FOR SELECT TO thyron_app, thyron_worker, thyron_platform_admin USING (status <> 'draft');
GRANT SELECT, INSERT, UPDATE ON global.invoice_country_configs TO thyron_commercial_admin;
GRANT SELECT ON global.invoice_country_configs TO thyron_app, thyron_worker, thyron_platform_admin;

-- The approved configuration for a customer: its national environment's own, else its country's.
CREATE FUNCTION global.invoice_config_for_tenant(p_tenant uuid) RETURNS global.invoice_country_configs
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT x.* FROM organisation.tenants t
    JOIN national.environments e ON e.id = t.national_environment_id
    JOIN global.countries c ON c.id = e.country_id
    JOIN global.invoice_country_configs x ON x.country_code = c.iso_code AND x.status = 'approved'
         AND (x.national_environment_id = e.id OR x.national_environment_id IS NULL)
   WHERE t.id = p_tenant
   ORDER BY x.national_environment_id NULLS LAST LIMIT 1
$$;
REVOKE ALL ON FUNCTION global.invoice_config_for_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.invoice_config_for_tenant(uuid) TO thyron_commercial_admin, thyron_app;
CREATE POLICY invoice_config_lookup ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.invoice_config', true) = 'on');

-- ======================================================================
-- Invoices: localised at issue
-- ======================================================================
ALTER TABLE billing.invoices
  ADD COLUMN country_config_id uuid REFERENCES global.invoice_country_configs(id),
  ADD COLUMN tax_lines         jsonb,
  ADD COLUMN localisation      jsonb;

-- Runs before the rules of 0004 and 0036 (trigger names sort first). On
-- issue: the approved configuration of the customer's country, a currency
-- it allows, the number from its counter, the tax from its rules, and a
-- snapshot of the entity, identifiers and wording. Never changed afterwards.
CREATE FUNCTION billing.localise_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE cfg global.invoice_country_configs; lines jsonb := '[]'; tax bigint := 0; r jsonb; amt bigint; seq bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
    NEW.country_config_id := OLD.country_config_id; NEW.tax_lines := OLD.tax_lines; NEW.localisation := OLD.localisation;
    RETURN NEW;
  END IF;
  IF NEW.status = 'draft' THEN RETURN NEW; END IF;
  PERFORM set_config('thyron.invoice_config', 'on', true);
  cfg := global.invoice_config_for_tenant(NEW.tenant_id);
  PERFORM set_config('thyron.invoice_config', '', true);
  IF cfg.id IS NULL THEN
    RAISE EXCEPTION 'the customer''s country has no approved invoicing configuration: an invoice is issued only under one'
      USING ERRCODE = 'check_violation', HINT = 'billing.country_config_required';
  END IF;
  IF NOT (NEW.currency = ANY (cfg.currencies)) THEN
    RAISE EXCEPTION 'the country''s configuration allows invoices in %', array_to_string(cfg.currencies, ', ')
      USING ERRCODE = 'check_violation', HINT = 'billing.currency_not_configured';
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(cfg.tax_rules) LOOP
    IF (r -> 'applies_to') ? NEW.invoice_type THEN
      amt := round(NEW.amount_minor * (r ->> 'rate_pct')::numeric / 100);
      tax := tax + amt;
      lines := lines || jsonb_build_object('code', r ->> 'code', 'label', r ->> 'label', 'rate_pct', (r ->> 'rate_pct')::numeric, 'amount_minor', amt);
    END IF;
  END LOOP;
  NEW.tax_minor := tax;
  NEW.tax_lines := lines;
  IF NEW.invoice_number IS NULL THEN
    UPDATE global.invoice_country_configs SET next_number = next_number + 1 WHERE id = cfg.id RETURNING next_number - 1 INTO seq;
    NEW.invoice_number := cfg.number_prefix || '-' || lpad(seq::text, cfg.number_padding, '0');
  END IF;
  NEW.country_config_id := cfg.id;
  NEW.localisation := jsonb_build_object('country_code', cfg.country_code, 'config_version', cfg.version, 'language', cfg.invoice_language,
    'legal_entity', cfg.legal_entity, 'tax_identifiers', cfg.tax_identifiers, 'wording', cfg.invoice_wording);
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_country BEFORE INSERT OR UPDATE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.localise_invoice();

-- ======================================================================
-- The customer's billing view
-- ======================================================================
GRANT SELECT ON billing.credit_notes, billing.invoice_balances TO thyron_app;

-- ======================================================================
-- Uganda: an example configuration, to be confirmed (not used until approved)
-- ======================================================================
-- What is recorded is what is publicly known and must still be confirmed:
-- Uganda's standard VAT rate is 18 % (Value Added Tax Act, Cap. 349), the
-- Uganda Revenue Authority issues a Taxpayer Identification Number (TIN),
-- and VAT-registered suppliers issue e-invoices through the authority's
-- EFRIS system. Who THYRON invoices from in Uganda, whether its services
-- are VAT-registrable there, withholding tax and the currencies are for
-- counsel and an accountant to confirm (D-45).
INSERT INTO global.invoice_country_configs (country_code, version, legal_entity, tax_identifiers, tax_rules, invoice_language, invoice_wording,
    contract_language, contract_wording, currencies, number_prefix, number_padding, confirmation_note)
VALUES ('UG', 1,
  '{"name": "[To be confirmed: the THYRON contracting entity for Uganda]", "address": "[To be confirmed]", "registration_number": "[To be confirmed]"}',
  '[{"scheme": "TIN", "value": "[To be confirmed: Uganda Revenue Authority TIN]"}]',
  '[{"code": "vat", "label": "VAT 18%", "rate_pct": 18, "applies_to": ["licence", "maintenance", "module", "implementation", "managed_service", "usage", "infrastructure", "training"]}]',
  'en',
  '{"title": "Tax invoice", "lines": ["[To be confirmed: the EFRIS fiscal document number and verification code, once issued through the Uganda Revenue Authority]", "[To be confirmed: payment terms and bank details]"]}',
  'en', '{"governing_law": "[To be confirmed by counsel]"}',
  '{UGX,USD}', 'UG-INV', 6,
  'Example configuration: to be confirmed by counsel and an accountant before it is approved. Not used for any invoice until then.');

RESET ROLE;
