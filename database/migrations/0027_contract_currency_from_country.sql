-- THYRON database migration 0027: a contract's currency comes from the
-- customer's national environment, not a fixed default (D-25: THYRON is a
-- global platform). Migration 0004 defaulted every contract to USD; a
-- contract recorded without a currency now takes its customer's national
-- environment's currency, and is refused if that environment has none.
SET ROLE thyron_owner;

ALTER TABLE commercial.contracts ALTER COLUMN currency DROP DEFAULT;

CREATE OR REPLACE FUNCTION commercial.contract_currency_default() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.currency IS NULL THEN
    SELECT e.default_currency INTO NEW.currency
      FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
     WHERE t.id = NEW.tenant_id;
    IF NEW.currency IS NULL THEN
      RAISE EXCEPTION 'a contract needs a currency: give one, or set the national environment''s default currency'
        USING ERRCODE = 'check_violation', HINT = 'commercial.currency_required';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION commercial.contract_currency_default() FROM PUBLIC;
CREATE TRIGGER contracts_currency_default BEFORE INSERT ON commercial.contracts
  FOR EACH ROW EXECUTE FUNCTION commercial.contract_currency_default();

RESET ROLE;
