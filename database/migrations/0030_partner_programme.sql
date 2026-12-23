-- THYRON database migration 0030: the certified-partner programme and
-- in-country support arrangements (milestone M15; specification 10 §6.3–§6.4,
-- 11 §4.3 and §14.2, 20 §14, 23 §9; docs/partners/PROGRAMME.md).
--
--   * Partner organisations in the global control plane, each with the
--     countries it may serve. A partner goes onboarding -> active <->
--     suspended -> terminated (final). It becomes active only with a signed
--     partner agreement recorded by a THYRON commercial administrator and
--     at least one country it serves; it is terminated only once none of its
--     support arrangements is live.
--   * Named certified engineers of a partner (the partner's own staff
--     reference and a display name; nothing else about the person).
--   * Certification records, of the organisation or of one engineer: what it
--     is certified for (installation, support, sovereign operation, managed
--     operations), the level, the support tiers for a support certification,
--     the validity period (at most three years), the evidence reference and
--     the issuer. A record is proposed by one THYRON super administrator and
--     issued by another (two-person rule); suspended with a reason and
--     reinstated only by someone other than the person who suspended it;
--     revoked with a reason (final); expired by the scheduled check once its
--     expiry date has passed; superseded when its renewal is issued.
--   * Support arrangements, kept by THYRON commercial administrators: a
--     partner supporting a national environment, optionally one customer of
--     it and one of that customer's deployment registrations, for a set of
--     certified scopes and, for support, one support tier (NFR-SU-01..04).
--     planned -> active <-> suspended -> ended, or cancelled before going
--     live. A partner is assigned, and an arrangement goes live or resumes,
--     only when the partner is active, serves the environment's country and
--     is certified for every scope (an active organisation certification and
--     an active certified engineer, valid on the day, covering the tier).
--   * Commercial terms are the owner's open decision (roadmap M15): the
--     schema keeps only references to the agreements and the state of the
--     partner agreement, never a price, fee or revenue share.
--   * Every change gives its reason and is written by the database to an
--     append-only log with the values it replaced; the API also writes the
--     platform audit chain and outbox events.
--   * Row-level security: super administrators, operators (read only, by the
--     triggers) and commercial administrators see the whole registry; a
--     national administrator sees only the partners serving its
--     environment's country and the arrangements of its environment. The
--     customer-facing application, workers and auditors have no access; the
--     worker runs only the expiry check.
SET ROLE thyron_owner;

-- ================================================================ vocabulary
-- The support tiers of specification 20 §14 (NFR-SU-01..04).
CREATE OR REPLACE FUNCTION global.valid_support_tiers(a text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT a IS NOT NULL AND array_position(a, NULL) IS NULL
     AND a <@ ARRAY['standard', 'extended_hours', 'platform_24x7', 'national_managed']::text[]
     AND cardinality(a) = (SELECT count(DISTINCT x) FROM unnest(a) x)
$$;
-- What a partner can be certified for.
CREATE OR REPLACE FUNCTION global.valid_partner_scopes(a text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT a IS NOT NULL AND cardinality(a) >= 1 AND array_position(a, NULL) IS NULL
     AND a <@ ARRAY['installation', 'support', 'sovereign_operation', 'managed_operations']::text[]
     AND cardinality(a) = (SELECT count(DISTINCT x) FROM unnest(a) x)
$$;

-- The reason a staff change gives (StaffDbService sets app.change_reason).
CREATE OR REPLACE FUNCTION global.partner_change_reason() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT NULLIF(btrim(current_setting('app.change_reason', true)), '') $$;

CREATE OR REPLACE FUNCTION global.partner_actor() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid $$;

-- ================================================================ tables
CREATE TABLE global.partners (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code                    text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9-]{2,39}$'),
    legal_name              text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 2 AND 200),
    -- The company registration number in its home register.
    registration_reference  text CHECK (length(btrim(registration_reference)) BETWEEN 1 AND 100),
    headquarters_country_id uuid NOT NULL REFERENCES global.countries(id),
    -- A role mailbox or ticket queue of the partner; never a person's private details.
    contact_reference       text CHECK (length(btrim(contact_reference)) BETWEEN 3 AND 200),
    status                  text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'suspended', 'terminated')),
    status_reason           text CHECK (length(btrim(status_reason)) BETWEEN 5 AND 500),
    -- Commercial terms are the owner's open decision: only the reference to
    -- the partner agreement and its state are kept, never amounts.
    agreement_reference     text CHECK (length(btrim(agreement_reference)) BETWEEN 3 AND 200),
    commercial_terms_status text NOT NULL DEFAULT 'none' CHECK (commercial_terms_status IN ('none', 'negotiation', 'signed', 'terminated')),
    created_by              uuid REFERENCES global.platform_operators(id),
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now(),
    status_changed_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT partners_reason CHECK (status NOT IN ('suspended', 'terminated') OR status_reason IS NOT NULL),
    CONSTRAINT partners_agreement CHECK (commercial_terms_status = 'none' OR agreement_reference IS NOT NULL),
    CONSTRAINT partners_active_signed CHECK (status <> 'active' OR commercial_terms_status = 'signed')
);
COMMENT ON TABLE global.partners IS
  'Certified-partner programme (M15): partner organisations. Commercial terms are referenced, never priced (owner decision open).';

CREATE TABLE global.partner_countries (
    partner_id   uuid NOT NULL REFERENCES global.partners(id),
    country_id   uuid NOT NULL REFERENCES global.countries(id),
    status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
    added_by     uuid REFERENCES global.platform_operators(id),
    added_at     timestamptz NOT NULL DEFAULT now(),
    withdrawn_at timestamptz,
    PRIMARY KEY (partner_id, country_id),
    CONSTRAINT partner_countries_withdrawn CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);

CREATE TABLE global.partner_engineers (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    partner_id              uuid NOT NULL REFERENCES global.partners(id),
    display_name            text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 2 AND 200),
    -- The partner's own staff number for the engineer.
    partner_staff_reference text NOT NULL CHECK (partner_staff_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'),
    status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
    status_reason           text CHECK (length(btrim(status_reason)) BETWEEN 5 AND 500),
    created_by              uuid REFERENCES global.platform_operators(id),
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now(),
    UNIQUE (partner_id, partner_staff_reference),
    UNIQUE (id, partner_id),
    CONSTRAINT partner_engineers_reason CHECK (status = 'active' OR status_reason IS NOT NULL)
);

CREATE TABLE global.partner_certifications (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    partner_id         uuid NOT NULL REFERENCES global.partners(id),
    -- NULL: the organisation's certification; else one named engineer's.
    engineer_id        uuid,
    scope              text NOT NULL CHECK (scope IN ('installation', 'support', 'sovereign_operation', 'managed_operations')),
    level              text NOT NULL CHECK (level IN ('associate', 'professional', 'expert')),
    support_tiers      text[] NOT NULL DEFAULT '{}' CHECK (global.valid_support_tiers(support_tiers)),
    valid_from         date NOT NULL,
    expires_on         date NOT NULL,
    -- Where the evidence is kept (assessment report, examination record); a reference, not the document.
    evidence_reference text NOT NULL CHECK (length(btrim(evidence_reference)) BETWEEN 5 AND 500),
    -- Who assessed it: THYRON's partner assurance or a named accredited body.
    issuer             text NOT NULL CHECK (length(btrim(issuer)) BETWEEN 2 AND 200),
    renews_id          uuid REFERENCES global.partner_certifications(id),
    status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'active', 'suspended', 'revoked', 'expired', 'superseded', 'withdrawn')),
    status_reason      text CHECK (length(btrim(status_reason)) BETWEEN 5 AND 500),
    proposed_by        uuid REFERENCES global.platform_operators(id),
    issued_by          uuid REFERENCES global.platform_operators(id),
    issued_at          timestamptz,
    suspended_by       uuid REFERENCES global.platform_operators(id),
    revoked_by         uuid REFERENCES global.platform_operators(id),
    revoked_at         timestamptz,
    -- Set once by the expiry check when it announces the coming expiry.
    expiry_notified_at timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    status_changed_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (engineer_id, partner_id) REFERENCES global.partner_engineers(id, partner_id),
    CONSTRAINT partner_certifications_period CHECK (expires_on > valid_from AND expires_on <= valid_from + 1096),
    CONSTRAINT partner_certifications_tiers CHECK ((scope = 'support') = (cardinality(support_tiers) > 0)),
    CONSTRAINT partner_certifications_issued CHECK (status IN ('pending', 'withdrawn') OR (issued_at IS NOT NULL AND issued_by IS NOT NULL)),
    CONSTRAINT partner_certifications_second_person CHECK (issued_by IS NULL OR proposed_by IS NULL OR issued_by <> proposed_by),
    CONSTRAINT partner_certifications_reason CHECK (status NOT IN ('suspended', 'revoked', 'withdrawn') OR status_reason IS NOT NULL),
    CONSTRAINT partner_certifications_revoked CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
-- One current certification, and one proposal, per holder and scope.
CREATE UNIQUE INDEX partner_certifications_one_current ON global.partner_certifications
  (partner_id, COALESCE(engineer_id, '00000000-0000-0000-0000-000000000000'::uuid), scope) WHERE status IN ('active', 'suspended');
CREATE UNIQUE INDEX partner_certifications_one_pending ON global.partner_certifications
  (partner_id, COALESCE(engineer_id, '00000000-0000-0000-0000-000000000000'::uuid), scope) WHERE status = 'pending';
CREATE INDEX partner_certifications_expiry ON global.partner_certifications (expires_on) WHERE status IN ('active', 'suspended');

CREATE TABLE commercial.partner_support_arrangements (
    id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    partner_id                 uuid NOT NULL REFERENCES global.partners(id),
    environment_id             uuid NOT NULL REFERENCES national.environments(id),
    -- Optional: the customer supported, and one of its deployments.
    tenant_id                  uuid REFERENCES organisation.tenants(id),
    deployment_registration_id uuid,
    scopes                     text[] NOT NULL CHECK (global.valid_partner_scopes(scopes)),
    support_tier               text CHECK (support_tier IN ('standard', 'extended_hours', 'platform_24x7', 'national_managed')),
    starts_on                  date NOT NULL,
    ends_on                    date,
    -- The support agreement; its commercial terms are the owner's open decision.
    agreement_reference        text CHECK (length(btrim(agreement_reference)) BETWEEN 3 AND 200),
    status                     text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'suspended', 'ended', 'cancelled')),
    status_reason              text CHECK (length(btrim(status_reason)) BETWEEN 5 AND 500),
    created_by                 uuid REFERENCES global.platform_operators(id),
    created_at                 timestamptz NOT NULL DEFAULT now(),
    updated_at                 timestamptz NOT NULL DEFAULT now(),
    status_changed_at          timestamptz NOT NULL DEFAULT now(),
    activated_at               timestamptz,
    ended_at                   timestamptz,
    FOREIGN KEY (deployment_registration_id, tenant_id) REFERENCES commercial.deployment_registrations(id, tenant_id),
    CONSTRAINT support_arrangements_registration_customer CHECK (deployment_registration_id IS NULL OR tenant_id IS NOT NULL),
    CONSTRAINT support_arrangements_tier CHECK (('support' = ANY (scopes)) = (support_tier IS NOT NULL)),
    CONSTRAINT support_arrangements_period CHECK (ends_on IS NULL OR ends_on > starts_on),
    CONSTRAINT support_arrangements_reason CHECK (status NOT IN ('suspended', 'ended', 'cancelled') OR status_reason IS NOT NULL),
    CONSTRAINT support_arrangements_activated CHECK (status NOT IN ('active', 'suspended', 'ended') OR activated_at IS NOT NULL),
    CONSTRAINT support_arrangements_ended CHECK ((status IN ('ended', 'cancelled')) = (ended_at IS NOT NULL))
);
CREATE INDEX support_arrangements_partner ON commercial.partner_support_arrangements (partner_id, status);
CREATE INDEX support_arrangements_environment ON commercial.partner_support_arrangements (environment_id, status);
CREATE INDEX support_arrangements_tenant ON commercial.partner_support_arrangements (tenant_id) WHERE tenant_id IS NOT NULL;

-- The append-only log of every registration and change, written by the database.
CREATE TABLE global.partner_registry_changes (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    object_type    text NOT NULL CHECK (object_type IN ('partner', 'partner_country', 'partner_engineer', 'partner_certification', 'support_arrangement')),
    object_id      uuid NOT NULL,
    partner_id     uuid NOT NULL REFERENCES global.partners(id),
    change_type    text NOT NULL CHECK (change_type IN ('created', 'status_changed', 'changed')),
    from_status    text,
    to_status      text NOT NULL,
    changed_fields text[] NOT NULL DEFAULT '{}',
    previous       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(previous) = 'object'),
    reason         text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    actor_id       uuid REFERENCES global.platform_operators(id),
    occurred_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX partner_registry_changes_object ON global.partner_registry_changes (object_id, id);
CREATE INDEX partner_registry_changes_partner ON global.partner_registry_changes (partner_id, id);
CREATE TRIGGER partner_registry_changes_append_only BEFORE UPDATE OR DELETE ON global.partner_registry_changes
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ================================================================ rules
CREATE OR REPLACE FUNCTION global.partner_staff_write(p_role text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'thyron_platform_admin' AND p_role = 'platform_super_admin' AND NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only an active THYRON super administrator changes the partner registry' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
  IF current_user = 'thyron_commercial_admin' AND NOT global.actor_is_operator('commercial_admin') THEN
    RAISE EXCEPTION 'only an active THYRON commercial administrator changes partner agreements and support arrangements'
      USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION global.partner_require_reason() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('thyron_platform_admin', 'thyron_commercial_admin') AND COALESCE(length(global.partner_change_reason()), 0) < 5 THEN
    RAISE EXCEPTION 'every change to the partner registry gives its reason (at least 5 characters)'
      USING ERRCODE = 'check_violation', HINT = 'partner.reason_required';
  END IF;
END
$$;

-- What keeps a partner from covering an arrangement on a day: 'partner_not_active',
-- 'country_not_served', 'environment_not_open', or a scope it is not certified
-- for. An empty array: covered.
CREATE OR REPLACE FUNCTION global.partner_cover_gaps(p_partner uuid, p_environment uuid, p_scopes text[], p_tier text, p_on date)
RETURNS text[]
LANGUAGE sql STABLE AS $$
  WITH env AS (SELECT e.country_id, e.status FROM national.environments e WHERE e.id = p_environment)
  SELECT ARRAY(
    SELECT 'partner_not_active' WHERE NOT EXISTS (SELECT 1 FROM global.partners p WHERE p.id = p_partner AND p.status = 'active')
    UNION ALL
    SELECT 'environment_not_open' WHERE NOT EXISTS (SELECT 1 FROM env WHERE env.status IN ('pending', 'pending_validation', 'active'))
    UNION ALL
    SELECT 'country_not_served' WHERE NOT EXISTS (
      SELECT 1 FROM global.partner_countries pc, env WHERE pc.partner_id = p_partner AND pc.country_id = env.country_id AND pc.status = 'active')
    UNION ALL
    SELECT s FROM unnest(p_scopes) s
     WHERE NOT EXISTS (SELECT 1 FROM global.partner_certifications c
                        WHERE c.partner_id = p_partner AND c.engineer_id IS NULL AND c.scope = s AND c.status = 'active'
                          AND c.valid_from <= p_on AND c.expires_on >= p_on
                          AND (s <> 'support' OR p_tier = ANY (c.support_tiers)))
        OR NOT EXISTS (SELECT 1 FROM global.partner_certifications c JOIN global.partner_engineers g ON g.id = c.engineer_id
                        WHERE c.partner_id = p_partner AND g.status = 'active' AND c.scope = s AND c.status = 'active'
                          AND c.valid_from <= p_on AND c.expires_on >= p_on))
$$;

-- ---------------------------------------------------------------- partners
CREATE OR REPLACE FUNCTION global.check_partner_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE commercial_change boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'partners are terminated, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM global.partner_staff_write('platform_super_admin');
    IF current_user = 'thyron_platform_admin' THEN NEW.created_by := global.partner_actor(); END IF;
    NEW.status := 'onboarding'; NEW.status_reason := NULL; NEW.created_at := now(); NEW.updated_at := now(); NEW.status_changed_at := now();
    IF current_user IN ('thyron_platform_admin', 'thyron_commercial_admin') THEN
      NEW.agreement_reference := NULL; NEW.commercial_terms_status := 'none';
    END IF;
    IF EXISTS (SELECT 1 FROM global.countries c WHERE c.id = NEW.headquarters_country_id AND c.status = 'withdrawn') THEN
      RAISE EXCEPTION 'the headquarters country is withdrawn' USING ERRCODE = 'check_violation', HINT = 'partner.country_withdrawn';
    END IF;
    RETURN NEW;
  END IF;

  commercial_change := ROW(NEW.agreement_reference, NEW.commercial_terms_status) IS DISTINCT FROM ROW(OLD.agreement_reference, OLD.commercial_terms_status);
  PERFORM global.partner_staff_write(CASE WHEN current_user = 'thyron_commercial_admin' THEN 'commercial_admin' ELSE 'platform_super_admin' END);
  IF NEW.code <> OLD.code OR NEW.headquarters_country_id <> OLD.headquarters_country_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a partner''s code and headquarters country never change' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
  END IF;
  IF OLD.status = 'terminated' AND NOT (commercial_change AND NEW.commercial_terms_status = 'terminated'
       AND NEW.agreement_reference IS NOT DISTINCT FROM OLD.agreement_reference
       AND ROW(NEW.legal_name, NEW.registration_reference, NEW.contact_reference, NEW.status, NEW.status_reason)
           IS NOT DISTINCT FROM ROW(OLD.legal_name, OLD.registration_reference, OLD.contact_reference, OLD.status, OLD.status_reason)) THEN
    RAISE EXCEPTION 'a terminated partner is final (its agreement may only be recorded as terminated)' USING ERRCODE = 'check_violation', HINT = 'partner.final';
  END IF;
  PERFORM global.partner_require_reason();
  IF commercial_change AND OLD.commercial_terms_status = 'terminated' THEN
    RAISE EXCEPTION 'a terminated partner agreement is final; record a new partner' USING ERRCODE = 'check_violation', HINT = 'partner.agreement_final';
  END IF;
  IF commercial_change AND NEW.commercial_terms_status <> 'signed' AND OLD.status IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'an active or suspended partner keeps its signed agreement; terminate the partner first' USING ERRCODE = 'check_violation', HINT = 'partner.agreement_required';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'onboarding' AND NEW.status IN ('active', 'terminated'))
         OR (OLD.status = 'active'     AND NEW.status IN ('suspended', 'terminated'))
         OR (OLD.status = 'suspended'  AND NEW.status IN ('active', 'terminated'))) THEN
      RAISE EXCEPTION 'a partner goes from onboarding to active, may be suspended and restored, and ends terminated (not % to %)', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
    END IF;
    IF NEW.status = 'active' THEN
      IF NEW.commercial_terms_status <> 'signed' THEN
        RAISE EXCEPTION 'a partner becomes active only with a signed partner agreement, recorded by a commercial administrator'
          USING ERRCODE = 'check_violation', HINT = 'partner.agreement_required';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM global.partner_countries pc WHERE pc.partner_id = NEW.id AND pc.status = 'active') THEN
        RAISE EXCEPTION 'a partner becomes active only for at least one country it serves' USING ERRCODE = 'check_violation', HINT = 'partner.no_country';
      END IF;
      NEW.status_reason := NULL;
    ELSE
      NEW.status_reason := COALESCE(global.partner_change_reason(), NEW.status_reason);
    END IF;
    IF NEW.status = 'terminated' AND EXISTS (
         SELECT 1 FROM commercial.partner_support_arrangements a WHERE a.partner_id = NEW.id AND a.status IN ('active', 'suspended')) THEN
      RAISE EXCEPTION 'end the partner''s live support arrangements before terminating it' USING ERRCODE = 'check_violation', HINT = 'partner.arrangements_live';
    END IF;
    NEW.status_changed_at := now();
  ELSE
    NEW.status_changed_at := OLD.status_changed_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER partners_rules BEFORE INSERT OR UPDATE OR DELETE ON global.partners
  FOR EACH ROW EXECUTE FUNCTION global.check_partner_change();

-- ---------------------------------------------------------------- countries served
CREATE OR REPLACE FUNCTION global.check_partner_country_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE p_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a country a partner served is withdrawn, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.immutable';
  END IF;
  PERFORM global.partner_staff_write('platform_super_admin');
  SELECT status INTO p_status FROM global.partners WHERE id = NEW.partner_id;
  IF p_status = 'terminated' THEN
    RAISE EXCEPTION 'a terminated partner is final' USING ERRCODE = 'check_violation', HINT = 'partner.final';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_platform_admin' THEN NEW.added_by := global.partner_actor(); END IF;
    NEW.status := 'active'; NEW.added_at := now(); NEW.withdrawn_at := NULL;
  ELSE
    IF NEW.partner_id <> OLD.partner_id OR NEW.country_id <> OLD.country_id OR NEW.added_by IS DISTINCT FROM OLD.added_by OR NEW.added_at <> OLD.added_at THEN
      RAISE EXCEPTION 'which partner and country never change' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
    END IF;
    PERFORM global.partner_require_reason();
    IF NEW.status = 'withdrawn' AND OLD.status = 'active' THEN
      NEW.withdrawn_at := now();
      IF EXISTS (SELECT 1 FROM commercial.partner_support_arrangements a JOIN national.environments e ON e.id = a.environment_id
                  WHERE a.partner_id = NEW.partner_id AND e.country_id = NEW.country_id AND a.status IN ('planned', 'active', 'suspended')) THEN
        RAISE EXCEPTION 'end or cancel the partner''s support arrangements in this country first' USING ERRCODE = 'check_violation', HINT = 'partner.arrangements_live';
      END IF;
      IF EXISTS (SELECT 1 FROM global.partners p WHERE p.id = NEW.partner_id AND p.status IN ('active', 'suspended'))
         AND NOT EXISTS (SELECT 1 FROM global.partner_countries pc WHERE pc.partner_id = NEW.partner_id AND pc.country_id <> NEW.country_id AND pc.status = 'active') THEN
        RAISE EXCEPTION 'an active partner serves at least one country; terminate the partner instead' USING ERRCODE = 'check_violation', HINT = 'partner.no_country';
      END IF;
    ELSIF NEW.status = 'active' AND OLD.status = 'withdrawn' THEN
      NEW.withdrawn_at := NULL;
    END IF;
  END IF;
  IF NEW.status = 'active' AND EXISTS (SELECT 1 FROM global.countries c WHERE c.id = NEW.country_id AND c.status = 'withdrawn') THEN
    RAISE EXCEPTION 'the country is withdrawn' USING ERRCODE = 'check_violation', HINT = 'partner.country_withdrawn';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER partner_countries_rules BEFORE INSERT OR UPDATE OR DELETE ON global.partner_countries
  FOR EACH ROW EXECUTE FUNCTION global.check_partner_country_change();

-- ---------------------------------------------------------------- engineers
CREATE OR REPLACE FUNCTION global.check_partner_engineer_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE p_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an engineer is removed, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.immutable';
  END IF;
  PERFORM global.partner_staff_write('platform_super_admin');
  SELECT status INTO p_status FROM global.partners WHERE id = NEW.partner_id;
  IF TG_OP = 'INSERT' THEN
    IF p_status = 'terminated' THEN
      RAISE EXCEPTION 'a terminated partner is final' USING ERRCODE = 'check_violation', HINT = 'partner.final';
    END IF;
    IF current_user = 'thyron_platform_admin' THEN NEW.created_by := global.partner_actor(); END IF;
    NEW.status := 'active'; NEW.status_reason := NULL; NEW.created_at := now(); NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.partner_id <> OLD.partner_id OR NEW.partner_staff_reference <> OLD.partner_staff_reference
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an engineer''s partner and staff reference never change' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
  END IF;
  IF OLD.status = 'removed' THEN
    RAISE EXCEPTION 'a removed engineer is final' USING ERRCODE = 'check_violation', HINT = 'partner.final';
  END IF;
  PERFORM global.partner_require_reason();
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'active' AND NEW.status IN ('suspended', 'removed')) OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'removed'))) THEN
      RAISE EXCEPTION 'an engineer is active, suspended or removed (not % to %)', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
    END IF;
    IF NEW.status = 'active' AND p_status = 'terminated' THEN
      RAISE EXCEPTION 'a terminated partner is final' USING ERRCODE = 'check_violation', HINT = 'partner.final';
    END IF;
    NEW.status_reason := CASE WHEN NEW.status = 'active' THEN NULL ELSE COALESCE(global.partner_change_reason(), NEW.status_reason) END;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER partner_engineers_rules BEFORE INSERT OR UPDATE OR DELETE ON global.partner_engineers
  FOR EACH ROW EXECUTE FUNCTION global.check_partner_engineer_change();

-- ---------------------------------------------------------------- certifications
CREATE OR REPLACE FUNCTION global.check_partner_certification_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := global.partner_actor();
  staff boolean := current_user IN ('thyron_platform_admin', 'thyron_commercial_admin', 'thyron_national_admin', 'thyron_app', 'thyron_worker');
  p_status text; g_status text; prev record;
  superseding boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN superseding := COALESCE(current_setting('thyron.partner_supersede', true), '') = OLD.id::text; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'certification records are kept; revoke or withdraw one instead' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.immutable';
  END IF;
  IF NOT superseding THEN PERFORM global.partner_staff_write('platform_super_admin'); END IF;
  SELECT status INTO p_status FROM global.partners WHERE id = NEW.partner_id;
  IF NEW.engineer_id IS NOT NULL THEN SELECT status INTO g_status FROM global.partner_engineers WHERE id = NEW.engineer_id; END IF;

  IF TG_OP = 'INSERT' THEN
    IF staff THEN NEW.proposed_by := actor; END IF;
    NEW.status := 'pending'; NEW.status_reason := NULL; NEW.issued_by := NULL; NEW.issued_at := NULL; NEW.suspended_by := NULL;
    NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.expiry_notified_at := NULL;
    NEW.created_at := now(); NEW.updated_at := now(); NEW.status_changed_at := now();
    IF p_status IN ('suspended', 'terminated') THEN
      RAISE EXCEPTION 'a % partner cannot be certified', p_status USING ERRCODE = 'check_violation', HINT = 'partner.not_active';
    END IF;
    IF NEW.engineer_id IS NOT NULL AND g_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'only an active engineer is certified' USING ERRCODE = 'check_violation', HINT = 'partner.engineer_not_active';
    END IF;
    IF NEW.renews_id IS NOT NULL THEN
      SELECT partner_id, engineer_id, scope, status INTO prev FROM global.partner_certifications WHERE id = NEW.renews_id;
      IF prev.partner_id IS DISTINCT FROM NEW.partner_id OR prev.engineer_id IS DISTINCT FROM NEW.engineer_id OR prev.scope IS DISTINCT FROM NEW.scope THEN
        RAISE EXCEPTION 'a renewal is for the same holder and scope' USING ERRCODE = 'check_violation', HINT = 'partner.renewal_invalid';
      END IF;
      IF prev.status NOT IN ('active', 'expired') THEN
        RAISE EXCEPTION 'only an active or expired certification is renewed (this one is %)', prev.status USING ERRCODE = 'check_violation', HINT = 'partner.renewal_invalid';
      END IF;
    END IF;
    IF NEW.expires_on < current_date THEN
      RAISE EXCEPTION 'the certification would already have expired' USING ERRCODE = 'check_violation', HINT = 'partner.certification_expired';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.partner_id, NEW.engineer_id, NEW.scope, NEW.level, NEW.support_tiers, NEW.valid_from, NEW.expires_on, NEW.evidence_reference,
         NEW.issuer, NEW.renews_id, NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.partner_id, OLD.engineer_id, OLD.scope, OLD.level, OLD.support_tiers, OLD.valid_from, OLD.expires_on,
         OLD.evidence_reference, OLD.issuer, OLD.renews_id, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a certification record never changes; withdraw it, or renew it with a new record' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
  END IF;
  IF OLD.status IN ('revoked', 'superseded', 'withdrawn') THEN
    RAISE EXCEPTION 'a % certification is final', OLD.status USING ERRCODE = 'check_violation', HINT = 'partner.final';
  END IF;
  IF NEW.status = OLD.status THEN
    IF ROW(NEW.issued_by, NEW.issued_at, NEW.suspended_by, NEW.revoked_by, NEW.revoked_at) IS DISTINCT FROM
       ROW(OLD.issued_by, OLD.issued_at, OLD.suspended_by, OLD.revoked_by, OLD.revoked_at) THEN
      RAISE EXCEPTION 'who issued, suspended or revoked a certification is recorded by the database' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
    END IF;
    IF NEW.expiry_notified_at IS DISTINCT FROM OLD.expiry_notified_at AND (staff OR OLD.expiry_notified_at IS NOT NULL) THEN
      RAISE EXCEPTION 'the expiry notice is recorded once, by the expiry check' USING ERRCODE = 'check_violation', HINT = 'partner.immutable';
    END IF;
    NEW.status_reason := OLD.status_reason;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NOT ((OLD.status = 'pending'   AND NEW.status IN ('active', 'withdrawn'))
       OR (OLD.status = 'active'    AND NEW.status IN ('suspended', 'revoked', 'expired', 'superseded'))
       OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked', 'expired'))
       OR (OLD.status = 'expired'   AND NEW.status = 'superseded')) THEN
    RAISE EXCEPTION 'a certification cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
  END IF;
  IF NEW.status = 'expired' AND current_user <> 'thyron_owner' AND staff THEN
    RAISE EXCEPTION 'certifications expire by date, through the expiry check' USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
  END IF;
  IF NEW.status = 'expired' AND OLD.expires_on >= current_date THEN
    RAISE EXCEPTION 'the certification has not reached its expiry date' USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
  END IF;
  IF NEW.status = 'superseded' AND NOT superseding THEN
    RAISE EXCEPTION 'a certification is superseded when its renewal is issued' USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
  END IF;
  IF NEW.status <> 'expired' AND NOT superseding THEN PERFORM global.partner_require_reason(); END IF;

  NEW.status_changed_at := now(); NEW.updated_at := now();
  NEW.issued_by := OLD.issued_by; NEW.issued_at := OLD.issued_at; NEW.suspended_by := OLD.suspended_by;
  NEW.revoked_by := OLD.revoked_by; NEW.revoked_at := OLD.revoked_at; NEW.expiry_notified_at := OLD.expiry_notified_at;

  IF NEW.status = 'active' THEN
    -- Issuing (two-person rule) or reinstating (not by whoever suspended it).
    IF p_status IN ('suspended', 'terminated') THEN
      RAISE EXCEPTION 'a % partner''s certifications cannot be issued or reinstated', p_status USING ERRCODE = 'check_violation', HINT = 'partner.not_active';
    END IF;
    IF NEW.engineer_id IS NOT NULL AND g_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'only an active engineer is certified' USING ERRCODE = 'check_violation', HINT = 'partner.engineer_not_active';
    END IF;
    IF OLD.expires_on < current_date THEN
      RAISE EXCEPTION 'the certification has expired; renew it' USING ERRCODE = 'check_violation', HINT = 'partner.certification_expired';
    END IF;
    IF OLD.status = 'pending' THEN
      NEW.issued_by := actor; NEW.issued_at := now();
      IF actor IS NULL AND staff THEN
        RAISE EXCEPTION 'an issued certification names who issued it' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
      END IF;
      IF actor IS NOT NULL AND actor = OLD.proposed_by THEN
        RAISE EXCEPTION 'a certification is issued by someone other than the person who proposed it' USING ERRCODE = 'check_violation', HINT = 'partner.second_person_required';
      END IF;
      IF EXISTS (SELECT 1 FROM global.partner_certifications c
                  WHERE c.partner_id = NEW.partner_id AND c.engineer_id IS NOT DISTINCT FROM NEW.engineer_id AND c.scope = NEW.scope
                    AND c.status IN ('active', 'suspended') AND c.id IS DISTINCT FROM NEW.renews_id) THEN
        RAISE EXCEPTION 'the holder already has a current certification for this scope; propose a renewal of it' USING ERRCODE = 'check_violation', HINT = 'partner.certification_exists';
      END IF;
      IF NEW.renews_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM global.partner_certifications c WHERE c.id = NEW.renews_id AND c.status IN ('active', 'expired')) THEN
          RAISE EXCEPTION 'the certification it renews is no longer active or expired' USING ERRCODE = 'check_violation', HINT = 'partner.renewal_invalid';
        END IF;
        PERFORM set_config('thyron.partner_supersede', NEW.renews_id::text, true);
        UPDATE global.partner_certifications SET status = 'superseded' WHERE id = NEW.renews_id;
        PERFORM set_config('thyron.partner_supersede', '', true);
      END IF;
    ELSE
      IF actor IS NOT NULL AND actor = OLD.suspended_by THEN
        RAISE EXCEPTION 'a certification is reinstated by someone other than the person who suspended it' USING ERRCODE = 'check_violation', HINT = 'partner.second_person_required';
      END IF;
      NEW.suspended_by := NULL;
    END IF;
    NEW.status_reason := NULL;
  ELSIF NEW.status = 'suspended' THEN
    NEW.suspended_by := actor; NEW.status_reason := COALESCE(global.partner_change_reason(), NEW.status_reason);
  ELSIF NEW.status = 'revoked' THEN
    NEW.revoked_by := actor; NEW.revoked_at := now(); NEW.status_reason := COALESCE(global.partner_change_reason(), NEW.status_reason);
  ELSIF NEW.status = 'withdrawn' THEN
    NEW.status_reason := COALESCE(global.partner_change_reason(), NEW.status_reason);
  ELSIF NEW.status = 'superseded' THEN
    NEW.status_reason := OLD.status_reason;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER partner_certifications_rules BEFORE INSERT OR UPDATE OR DELETE ON global.partner_certifications
  FOR EACH ROW EXECUTE FUNCTION global.check_partner_certification_change();

-- ---------------------------------------------------------------- support arrangements
CREATE OR REPLACE FUNCTION global.check_support_arrangement_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  t record; reg_status text; gaps text[]; check_cover boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'support arrangements are ended or cancelled, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.immutable';
  END IF;
  PERFORM global.partner_staff_write('commercial_admin');
  IF current_user = 'thyron_platform_admin' THEN
    RAISE EXCEPTION 'support arrangements are kept by THYRON commercial administrators' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_commercial_admin' THEN NEW.created_by := global.partner_actor(); END IF;
    NEW.status := 'planned'; NEW.status_reason := NULL; NEW.activated_at := NULL; NEW.ended_at := NULL;
    NEW.created_at := now(); NEW.updated_at := now(); NEW.status_changed_at := now();
    check_cover := true;
  ELSE
    IF NEW.partner_id <> OLD.partner_id OR NEW.environment_id <> OLD.environment_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.deployment_registration_id IS DISTINCT FROM OLD.deployment_registration_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'an arrangement''s partner, environment, customer and deployment never change; make a new arrangement'
        USING ERRCODE = 'check_violation', HINT = 'partner.arrangement_immutable';
    END IF;
    IF OLD.status IN ('ended', 'cancelled') THEN
      RAISE EXCEPTION 'an % arrangement is final', OLD.status USING ERRCODE = 'check_violation', HINT = 'partner.final';
    END IF;
    PERFORM global.partner_require_reason();
    IF NEW.starts_on <> OLD.starts_on AND OLD.status <> 'planned' THEN
      RAISE EXCEPTION 'the start date is fixed once the arrangement has gone live' USING ERRCODE = 'check_violation', HINT = 'partner.arrangement_immutable';
    END IF;
    IF NEW.status <> OLD.status THEN
      IF NOT ((OLD.status = 'planned'   AND NEW.status IN ('active', 'cancelled'))
           OR (OLD.status = 'active'    AND NEW.status IN ('suspended', 'ended'))
           OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'ended'))) THEN
        RAISE EXCEPTION 'an arrangement goes from planned to active, may be suspended and resumed, and ends; it may be cancelled before it goes live (not % to %)',
          OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'partner.invalid_transition';
      END IF;
      NEW.status_changed_at := now();
      NEW.activated_at := CASE WHEN NEW.status = 'active' THEN COALESCE(OLD.activated_at, now()) ELSE OLD.activated_at END;
      NEW.ended_at := CASE WHEN NEW.status IN ('ended', 'cancelled') THEN now() END;
      NEW.status_reason := CASE WHEN NEW.status = 'active' THEN NULL ELSE COALESCE(global.partner_change_reason(), NEW.status_reason) END;
      IF NEW.status = 'active' THEN
        check_cover := true;
        IF NEW.ends_on IS NOT NULL AND NEW.ends_on <= current_date THEN
          RAISE EXCEPTION 'the arrangement''s end date has passed' USING ERRCODE = 'check_violation', HINT = 'partner.arrangement_period';
        END IF;
      END IF;
    ELSE
      NEW.status_changed_at := OLD.status_changed_at; NEW.activated_at := OLD.activated_at; NEW.ended_at := OLD.ended_at; NEW.status_reason := OLD.status_reason;
      check_cover := ROW(NEW.scopes, NEW.support_tier, NEW.starts_on) IS DISTINCT FROM ROW(OLD.scopes, OLD.support_tier, OLD.starts_on) AND NEW.status IN ('planned', 'active');
    END IF;
    NEW.updated_at := now();
  END IF;

  IF NEW.tenant_id IS NOT NULL AND (TG_OP = 'INSERT' OR check_cover) THEN
    SELECT national_environment_id, status INTO t FROM organisation.tenants WHERE id = NEW.tenant_id;
    IF t.national_environment_id IS DISTINCT FROM NEW.environment_id THEN
      RAISE EXCEPTION 'the customer belongs to another national environment' USING ERRCODE = 'check_violation', HINT = 'partner.customer_environment';
    END IF;
    IF t.status = 'terminated' THEN
      RAISE EXCEPTION 'the customer is terminated' USING ERRCODE = 'check_violation', HINT = 'partner.customer_terminated';
    END IF;
  END IF;
  IF NEW.deployment_registration_id IS NOT NULL AND (TG_OP = 'INSERT' OR check_cover) THEN
    SELECT status INTO reg_status FROM commercial.deployment_registrations WHERE id = NEW.deployment_registration_id;
    IF reg_status IN ('decommissioned', 'cancelled') THEN
      RAISE EXCEPTION 'the deployment registration is %', reg_status USING ERRCODE = 'check_violation', HINT = 'partner.deployment_closed';
    END IF;
  END IF;

  -- Assignment: refused for a partner that is not active, does not serve the
  -- country, or is not certified (expired, suspended, revoked or missing).
  IF check_cover THEN
    gaps := global.partner_cover_gaps(NEW.partner_id, NEW.environment_id, NEW.scopes, NEW.support_tier, GREATEST(current_date, NEW.starts_on));
    IF 'partner_not_active' = ANY (gaps) THEN
      RAISE EXCEPTION 'the partner is not active' USING ERRCODE = 'check_violation', HINT = 'partner.not_active';
    ELSIF 'environment_not_open' = ANY (gaps) THEN
      RAISE EXCEPTION 'the national environment is suspended or retired' USING ERRCODE = 'check_violation', HINT = 'partner.environment_not_open';
    ELSIF 'country_not_served' = ANY (gaps) THEN
      RAISE EXCEPTION 'the partner does not serve this environment''s country' USING ERRCODE = 'check_violation', HINT = 'partner.country_not_served';
    ELSIF cardinality(gaps) > 0 THEN
      RAISE EXCEPTION 'the partner is not certified for: % (an active, unexpired organisation certification and certified engineer are needed%)',
        array_to_string(gaps, ', '), CASE WHEN 'support' = ANY (gaps) THEN ', covering the support tier' ELSE '' END
        USING ERRCODE = 'check_violation', HINT = 'partner.not_certified';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER partner_support_arrangements_rules BEFORE INSERT OR UPDATE OR DELETE ON commercial.partner_support_arrangements
  FOR EACH ROW EXECUTE FUNCTION global.check_support_arrangement_change();

-- ---------------------------------------------------------------- the change log
CREATE OR REPLACE FUNCTION global.log_partner_registry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  why text := COALESCE(left(NULLIF(btrim(current_setting('app.change_reason', true)), ''), 500), 'recorded by the platform');
  kind text := TG_ARGV[0];
  watched text[] := TG_ARGV[1]::text[];
  fields text[] := '{}'; prev jsonb := '{}'; o jsonb; n jsonb := to_jsonb(NEW); k text;
  obj uuid; partner uuid;
BEGIN
  IF actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM global.platform_operators WHERE id = actor) THEN actor := NULL; END IF;
  partner := CASE WHEN kind = 'partner' THEN (n ->> 'id')::uuid ELSE (n ->> 'partner_id')::uuid END;
  -- A country a partner serves is named by the partner and the country; the log names the country.
  obj := CASE WHEN kind = 'partner_country' THEN (n ->> 'country_id')::uuid ELSE (n ->> 'id')::uuid END;
  IF NEW.status = 'superseded' AND TG_OP = 'UPDATE' AND kind = 'partner_certification' THEN
    why := 'superseded by its renewal';
  ELSIF kind = 'partner_certification' AND NEW.status = 'expired' AND TG_OP = 'UPDATE' THEN
    why := 'expired on ' || (n ->> 'expires_on');
  END IF;
  PERFORM set_config('thyron.partner_log', obj::text, true);
  IF TG_OP = 'INSERT' THEN
    INSERT INTO global.partner_registry_changes (object_type, object_id, partner_id, change_type, to_status, reason, actor_id)
    VALUES (kind, obj, partner, 'created', NEW.status, why, actor);
  ELSE
    o := to_jsonb(OLD);
    FOREACH k IN ARRAY watched LOOP
      IF o -> k IS DISTINCT FROM n -> k THEN fields := fields || k; prev := prev || jsonb_build_object(k, o -> k); END IF;
    END LOOP;
    IF NEW.status <> OLD.status OR cardinality(fields) > 0 THEN
      INSERT INTO global.partner_registry_changes (object_type, object_id, partner_id, change_type, from_status, to_status, changed_fields, previous, reason, actor_id)
      VALUES (kind, obj, partner, CASE WHEN NEW.status <> OLD.status THEN 'status_changed' ELSE 'changed' END, OLD.status, NEW.status, fields, prev, why, actor);
    END IF;
  END IF;
  PERFORM set_config('thyron.partner_log', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER partners_log AFTER INSERT OR UPDATE ON global.partners
  FOR EACH ROW EXECUTE FUNCTION global.log_partner_registry('partner',
    '{legal_name,registration_reference,contact_reference,agreement_reference,commercial_terms_status}');
CREATE TRIGGER partner_countries_log AFTER INSERT OR UPDATE ON global.partner_countries
  FOR EACH ROW EXECUTE FUNCTION global.log_partner_registry('partner_country', '{}');
CREATE TRIGGER partner_engineers_log AFTER INSERT OR UPDATE ON global.partner_engineers
  FOR EACH ROW EXECUTE FUNCTION global.log_partner_registry('partner_engineer', '{display_name}');
CREATE TRIGGER partner_certifications_log AFTER INSERT OR UPDATE ON global.partner_certifications
  FOR EACH ROW EXECUTE FUNCTION global.log_partner_registry('partner_certification', '{}');
CREATE TRIGGER partner_support_arrangements_log AFTER INSERT OR UPDATE ON commercial.partner_support_arrangements
  FOR EACH ROW EXECUTE FUNCTION global.log_partner_registry('support_arrangement', '{scopes,support_tier,starts_on,ends_on,agreement_reference}');

-- ---------------------------------------------------------------- what an arrangement lacks today
-- A live arrangement whose partner lost its cover (a certification expired,
-- was suspended or revoked, the partner was suspended) is flagged, not ended:
-- the commercial administrator decides.
CREATE OR REPLACE FUNCTION global.support_arrangement_gaps(p_arrangement uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN a.status IN ('ended', 'cancelled') THEN '{}'::text[]
              ELSE global.partner_cover_gaps(a.partner_id, a.environment_id, a.scopes, a.support_tier, GREATEST(current_date, a.starts_on)) END
    FROM commercial.partner_support_arrangements a WHERE a.id = p_arrangement
$$;

-- ---------------------------------------------------------------- the expiry check
-- Run by the worker on a schedule (and by a super administrator on demand):
-- marks every active or suspended certification past its expiry date as
-- expired, and announces once each certification that expires within the
-- notice period. Returns what it did, with the live arrangements each
-- certification supported, as platform events (no tenant).
CREATE POLICY partner_expiry_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (tenant_id IS NULL AND event_type IN ('partner.certification.expired', 'partner.certification.expiring') AND aggregate_type = 'partner_certification');
CREATE OR REPLACE FUNCTION global.expire_partner_certifications(p_notice_days integer)
RETURNS TABLE (certification_id uuid, partner_id uuid, engineer_id uuid, scope text, expires_on date, outcome text, live_arrangements integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE c record; n integer; allowed boolean; was_reason text := current_setting('app.change_reason', true);
BEGIN
  -- Staff name themselves (app.actor_id); the worker names nobody.
  IF NULLIF(current_setting('app.actor_id', true), '') IS NOT NULL THEN
    allowed := pg_has_role(session_user, 'thyron_platform_admin', 'MEMBER') AND global.actor_is_operator('platform_super_admin');
  ELSE
    allowed := security.worker_session();
  END IF;
  IF NOT allowed THEN
    RAISE EXCEPTION 'the expiry check is run by the worker or a THYRON super administrator' USING ERRCODE = 'insufficient_privilege', HINT = 'partner.not_permitted';
  END IF;
  IF p_notice_days IS NULL OR p_notice_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'the notice period is 1 to 365 days' USING ERRCODE = 'check_violation', HINT = 'partner.notice_invalid';
  END IF;
  PERFORM set_config('app.change_reason', '', true);
  FOR c IN SELECT x.id, x.partner_id, x.engineer_id, x.scope, x.expires_on, x.status, x.expiry_notified_at
             FROM global.partner_certifications x
            WHERE x.status IN ('active', 'suspended')
              AND (x.expires_on < current_date OR (x.expiry_notified_at IS NULL AND x.expires_on < current_date + p_notice_days))
            ORDER BY x.expires_on, x.id FOR UPDATE LOOP
    SELECT count(*) INTO n FROM commercial.partner_support_arrangements a
     WHERE a.partner_id = c.partner_id AND a.status IN ('active', 'suspended') AND c.scope = ANY (a.scopes);
    IF c.expires_on < current_date THEN
      UPDATE global.partner_certifications SET status = 'expired' WHERE id = c.id;
      outcome := 'expired';
    ELSE
      UPDATE global.partner_certifications SET expiry_notified_at = now() WHERE id = c.id;
      outcome := 'expiring';
    END IF;
    INSERT INTO events.outbox (tenant_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (NULL, 'partner.certification.' || outcome, 'partner_certification', c.id, 'system', 'partner-expiry-check',
            jsonb_build_object('certification_id', c.id, 'partner_id', c.partner_id, 'engineer_id', c.engineer_id, 'scope', c.scope,
                               'expires_on', c.expires_on, 'days_remaining', c.expires_on - current_date, 'live_arrangements', n));
    certification_id := c.id; partner_id := c.partner_id; engineer_id := c.engineer_id; scope := c.scope; expires_on := c.expires_on; live_arrangements := n;
    RETURN NEXT;
  END LOOP;
  PERFORM set_config('app.change_reason', COALESCE(was_reason, ''), true);
END
$$;
REVOKE ALL ON FUNCTION global.expire_partner_certifications(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.expire_partner_certifications(integer) TO thyron_worker, thyron_platform_admin;

-- ================================================================ row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['global.partners', 'global.partner_countries', 'global.partner_engineers', 'global.partner_certifications',
                           'commercial.partner_support_arrangements', 'global.partner_registry_changes'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker, thyron_auditor', t);
    -- The expiry check, the log, a customer's data export and deletion after
    -- exit run as the owner (definer functions; the last two in the customer's context).
    IF t <> 'global.partner_registry_changes' THEN
      EXECUTE format('CREATE POLICY owner_all ON %s FOR ALL TO thyron_owner USING (true) WITH CHECK (true)', t);
    END IF;
    EXECUTE format('CREATE POLICY staff_all ON %s FOR ALL TO thyron_platform_admin, thyron_commercial_admin USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
CREATE POLICY owner_read ON global.partner_registry_changes FOR SELECT TO thyron_owner USING (true);
CREATE POLICY log_write ON global.partner_registry_changes FOR INSERT TO thyron_owner
  WITH CHECK (COALESCE(current_setting('thyron.partner_log', true), '') = object_id::text);

-- A national administrator: the partners serving its environment's country,
-- their engineers, certifications and log, and its environment's arrangements.
CREATE OR REPLACE FUNCTION global.partner_serves_my_country(p_partner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM global.partner_countries pc JOIN national.environments e ON e.country_id = pc.country_id
                  WHERE pc.partner_id = p_partner AND e.id = NULLIF(current_setting('app.environment_id', true), '')::uuid)
$$;
REVOKE ALL ON FUNCTION global.partner_serves_my_country(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.partner_serves_my_country(uuid) TO thyron_national_admin;
CREATE POLICY national_read ON global.partners FOR SELECT TO thyron_national_admin USING (global.partner_serves_my_country(id));
CREATE POLICY national_read ON global.partner_countries FOR SELECT TO thyron_national_admin USING (global.partner_serves_my_country(partner_id));
CREATE POLICY national_read ON global.partner_engineers FOR SELECT TO thyron_national_admin USING (global.partner_serves_my_country(partner_id));
CREATE POLICY national_read ON global.partner_certifications FOR SELECT TO thyron_national_admin USING (global.partner_serves_my_country(partner_id));
CREATE POLICY national_read ON global.partner_registry_changes FOR SELECT TO thyron_national_admin
  USING (global.partner_serves_my_country(partner_id) AND object_type <> 'support_arrangement');
CREATE POLICY national_read ON commercial.partner_support_arrangements FOR SELECT TO thyron_national_admin
  USING (environment_id = security.current_environment_id());

-- ================================================================ privileges
-- Super administrators (and operators, read only: the triggers refuse their
-- writes) keep the partners, the countries they serve, their engineers and
-- certifications; they read the arrangements. Commercial administrators keep
-- the partner agreement and the arrangements and read the rest. National
-- administrators read their country's part. Nobody deletes.
GRANT SELECT ON global.partners, global.partner_countries, global.partner_engineers, global.partner_certifications,
  commercial.partner_support_arrangements, global.partner_registry_changes TO thyron_platform_admin, thyron_commercial_admin, thyron_national_admin;
GRANT INSERT (code, legal_name, registration_reference, headquarters_country_id, contact_reference),
      UPDATE (legal_name, registration_reference, contact_reference, status, status_reason) ON global.partners TO thyron_platform_admin;
GRANT UPDATE (agreement_reference, commercial_terms_status) ON global.partners TO thyron_commercial_admin;
GRANT INSERT (partner_id, country_id), UPDATE (status) ON global.partner_countries TO thyron_platform_admin;
GRANT INSERT (partner_id, display_name, partner_staff_reference), UPDATE (display_name, status, status_reason) ON global.partner_engineers TO thyron_platform_admin;
GRANT INSERT (partner_id, engineer_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer, renews_id),
      UPDATE (status, status_reason) ON global.partner_certifications TO thyron_platform_admin;
GRANT INSERT (partner_id, environment_id, tenant_id, deployment_registration_id, scopes, support_tier, starts_on, ends_on, agreement_reference),
      UPDATE (scopes, support_tier, starts_on, ends_on, agreement_reference, status, status_reason) ON commercial.partner_support_arrangements TO thyron_commercial_admin;
GRANT USAGE ON SCHEMA commercial TO thyron_national_admin;
-- What the rules read.
GRANT EXECUTE ON FUNCTION global.partner_cover_gaps(uuid, uuid, text[], text, date), global.support_arrangement_gaps(uuid)
  TO thyron_platform_admin, thyron_commercial_admin, thyron_national_admin;

-- A customer's support arrangements are exported with its data (they hold a
-- tenant_id) and kept after exit: they are THYRON's commercial record of who
-- supported the deployment, like the deployment registrations (migration 0028).
-- The catalogue is fixed and under forced row-level security: the migration
-- adds its rule as the superuser, with its guard off for this one insert.
RESET ROLE;
ALTER TABLE compliance.deletion_rules DISABLE TRIGGER deletion_rules_fixed;
INSERT INTO compliance.deletion_rules (table_name, disposition, keep_where, reason) VALUES
  ('commercial.partner_support_arrangements', 'retain', NULL,
   'Who supported the customer''s deployment, in which scope and tier (M15): a commercial record, never deleted');
ALTER TABLE compliance.deletion_rules ENABLE TRIGGER deletion_rules_fixed;
