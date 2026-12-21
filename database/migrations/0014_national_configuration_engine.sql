-- THYRON database migration 0014: the national configuration engine (milestone M3).
--
-- Specification 02 sections 1.2 and 3-8, 09 section 2:
--   * independent national environments, each with its own configuration
--     package: languages, time zones, currency, regulatory configuration,
--     data residency, platform availability, service availability and
--     security requirements;
--   * every change to a package is a new, immutable configuration version
--     (a full snapshot), with who changed it and why;
--   * the country rules registry: versioned jurisdiction profiles, reviewed
--     by qualified counsel and approved by a second person before they count;
--   * localisation: environments use only available language packs;
--   * "a country selection must never automatically grant legal permission":
--     activation needs a supported country, an approved and currently
--     effective data-protection profile, and, if it runs on a deployment, an
--     active deployment in its own data region; modules that need legal
--     authorisation are available only under an approved intelligence-law
--     profile.
--
-- National administrators are accounts of THYRON's staff identity provider
-- (global.platform_operators, role national_admin), each bound to one
-- environment. They work through thyron_national_admin, which sees and
-- changes only its own environment (app.environment_id) and cannot change an
-- environment's status, country, data residency after activation, or approve
-- rules. THYRON super administrators (thyron_platform_admin) do those.
SET ROLE thyron_owner;

RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'thyron_national_admin') THEN
    CREATE ROLE thyron_national_admin NOLOGIN;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO thyron_national_admin', current_database());
END
$$;
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- national administrators
ALTER TABLE global.platform_operators
  ADD COLUMN environment_id uuid REFERENCES national.environments(id),
  DROP CONSTRAINT platform_operators_role_code_check,
  ADD CONSTRAINT platform_operators_role_code_check CHECK (role_code IN (
    'platform_super_admin', 'platform_operator', 'deployment_reporter', 'national_admin')),
  ADD CONSTRAINT national_admin_has_one_environment CHECK ((role_code = 'national_admin') = (environment_id IS NOT NULL)),
  ADD CONSTRAINT national_admin_is_a_person CHECK (role_code <> 'national_admin' OR kind = 'human');

DROP FUNCTION global.resolve_platform_operator(text);
CREATE FUNCTION global.resolve_platform_operator(p_subject text)
RETURNS TABLE (operator_id uuid, display_name text, kind text, role_code text, environment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.display_name, o.kind, o.role_code, o.environment_id
    FROM global.platform_operators o
   WHERE o.external_identity_id = p_subject AND o.status = 'active'
$$;
GRANT CREATE ON SCHEMA global TO thyron_authn;
ALTER FUNCTION global.resolve_platform_operator(text) OWNER TO thyron_authn;
REVOKE CREATE ON SCHEMA global FROM thyron_authn;
REVOKE ALL ON FUNCTION global.resolve_platform_operator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.resolve_platform_operator(text) TO thyron_platform_admin;

CREATE OR REPLACE FUNCTION security.current_environment_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.environment_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------- localisation packs
CREATE TABLE global.language_packs (
    code         text PRIMARY KEY CHECK (code ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),   -- BCP 47
    name         text NOT NULL,
    direction    text NOT NULL DEFAULT 'ltr' CHECK (direction IN ('ltr', 'rtl')),
    completeness smallint NOT NULL DEFAULT 0 CHECK (completeness BETWEEN 0 AND 100),
    status       text NOT NULL DEFAULT 'beta' CHECK (status IN ('available', 'beta', 'withdrawn'))
);
INSERT INTO global.language_packs (code, name, direction, completeness, status) VALUES
  ('en',    'English',                 'ltr', 100, 'available'),
  ('en-US', 'English (United States)', 'ltr', 100, 'available'),
  ('en-GB', 'English (United Kingdom)','ltr', 100, 'available'),
  ('fr',    'French',                  'ltr', 100, 'available'),
  ('fr-CM', 'French (Cameroon)',       'ltr',  90, 'available'),
  ('nb',    'Norwegian Bokmål',        'ltr', 100, 'available'),
  ('nn',    'Norwegian Nynorsk',       'ltr',  80, 'available'),
  ('sw',    'Swahili',                 'ltr',  70, 'beta'),
  ('lg',    'Luganda',                 'ltr',  40, 'beta'),
  ('es',    'Spanish',                 'ltr', 100, 'available'),
  ('pt',    'Portuguese',              'ltr',  90, 'available'),
  ('de',    'German',                  'ltr',  90, 'available'),
  ('ar',    'Arabic',                  'rtl',  60, 'beta');
GRANT SELECT ON global.language_packs TO thyron_app, thyron_worker, thyron_platform_admin;
GRANT INSERT, UPDATE (name, direction, completeness, status) ON global.language_packs TO thyron_platform_admin;

-- ---------------------------------------------------------------- the configuration package
CREATE OR REPLACE FUNCTION national.valid_security_requirements(s jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(s) = 'object'
     AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(s) k
                      WHERE k NOT IN ('session_timeout_minutes', 'customer_managed_keys', 'ip_allowlist_required', 'phishing_resistant_mfa'))
     AND (NOT s ? 'session_timeout_minutes' OR (jsonb_typeof(s -> 'session_timeout_minutes') = 'number'
          AND (s ->> 'session_timeout_minutes')::numeric BETWEEN 5 AND 720))
     AND (NOT s ? 'customer_managed_keys'  OR jsonb_typeof(s -> 'customer_managed_keys')  = 'boolean')
     AND (NOT s ? 'ip_allowlist_required'  OR jsonb_typeof(s -> 'ip_allowlist_required')  = 'boolean')
     AND (NOT s ? 'phishing_resistant_mfa' OR jsonb_typeof(s -> 'phishing_resistant_mfa') = 'boolean')
$$;

ALTER TABLE national.environments
  ADD COLUMN processing_regions     text[] NOT NULL DEFAULT '{}',
  ADD COLUMN ai_processing_regions  text[] NOT NULL DEFAULT '{}',
  ADD COLUMN cross_border_transfers text NOT NULL DEFAULT 'prohibited'
    CHECK (cross_border_transfers IN ('prohibited', 'with_safeguards', 'permitted')),
  -- Multi-factor sign-in is always required and is not a setting.
  ADD COLUMN security_requirements  jsonb NOT NULL DEFAULT '{}' CHECK (national.valid_security_requirements(security_requirements)),
  ADD CONSTRAINT configuration_is_object CHECK (jsonb_typeof(configuration) = 'object' AND pg_column_size(configuration) <= 65536);

ALTER TABLE national.platform_availability
  ADD COLUMN verified_by uuid REFERENCES global.platform_operators(id),
  ADD COLUMN note        text CHECK (note IS NULL OR length(note) <= 1000),
  ADD CONSTRAINT verified_needs_who_and_when CHECK (status <> 'verified_available' OR (verified_at IS NOT NULL AND verified_by IS NOT NULL));

ALTER TABLE national.jurisdiction_profiles
  ADD COLUMN created_by  uuid REFERENCES global.platform_operators(id),
  ADD COLUMN approved_by uuid REFERENCES global.platform_operators(id),
  ADD CONSTRAINT approval_by_second_person CHECK (review_status NOT IN ('approved', 'superseded')
       OR approved_by IS NULL OR created_by IS NULL OR approved_by <> created_by),
  ADD CONSTRAINT effective_period CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from);
CREATE UNIQUE INDEX jurisdiction_profiles_one_approved
  ON national.jurisdiction_profiles (jurisdiction_id, profile_type) WHERE review_status = 'approved';

ALTER TABLE national.configuration_versions
  ADD CONSTRAINT configuration_versions_environment_fk_keep CHECK (version >= 1);
CREATE TRIGGER configuration_versions_append_only BEFORE UPDATE OR DELETE ON national.configuration_versions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The whole package of an environment, as one document. This is what a
-- configuration version stores and what the API exports.
CREATE OR REPLACE FUNCTION national.configuration_package(p_env uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'environment_id', e.id,
    'country', jsonb_build_object('id', c.id, 'iso_code', c.iso_code, 'name', c.name),
    'name', e.name,
    'languages', jsonb_build_object('default', e.default_language, 'additional', to_jsonb(e.additional_languages)),
    'time_zones', to_jsonb(e.time_zones),
    'currency', e.default_currency,
    'data_residency', jsonb_build_object('data_region', e.data_region, 'processing_regions', to_jsonb(e.processing_regions),
                                         'ai_processing_regions', to_jsonb(e.ai_processing_regions),
                                         'cross_border_transfers', e.cross_border_transfers, 'deployment_id', e.deployment_id),
    'security_requirements', e.security_requirements || '{"mfa_required": true}'::jsonb,
    'regulatory_configuration', e.configuration,
    'platform_availability', COALESCE((SELECT jsonb_agg(jsonb_build_object('platform', p.code, 'status', pa.status, 'verified_at', pa.verified_at) ORDER BY p.code)
                                         FROM national.platform_availability pa JOIN global.platforms p ON p.id = pa.platform_id
                                        WHERE pa.environment_id = e.id), '[]'::jsonb),
    'service_availability', COALESCE((SELECT jsonb_agg(jsonb_build_object('module', sa.module_code, 'status', sa.status, 'restriction_note', sa.restriction_note) ORDER BY sa.module_code)
                                        FROM national.service_availability sa WHERE sa.environment_id = e.id), '[]'::jsonb),
    'jurisdictions', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', j.code, 'name', j.name, 'level', j.level,
                                  'approved_profiles', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', jp.id, 'type', jp.profile_type, 'version', jp.version,
                                                                   'effective_from', jp.effective_from, 'effective_until', jp.effective_until) ORDER BY jp.profile_type)
                                                                   FROM national.jurisdiction_profiles jp
                                                                  WHERE jp.jurisdiction_id = j.id AND jp.review_status = 'approved'), '[]'::jsonb)) ORDER BY j.code)
                                 FROM national.jurisdictions j WHERE j.environment_id = e.id), '[]'::jsonb))
    FROM national.environments e JOIN global.countries c ON c.id = e.country_id
   WHERE e.id = p_env
$$;

-- A change needs a reason, given by the caller with set_config('app.change_reason', ..., true).
CREATE OR REPLACE FUNCTION national.require_change_reason() RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('thyron_app', 'thyron_worker', 'thyron_platform_admin', 'thyron_national_admin')
     AND COALESCE(length(trim(current_setting('app.change_reason', true))), 0) < 5 THEN
    RAISE EXCEPTION 'a configuration change needs a reason (at least 5 characters)'
      USING ERRCODE = 'check_violation', HINT = 'national.change_reason_required';
  END IF;
END
$$;

-- One configuration version per transaction: the first change in a
-- transaction opens a new version number; later changes in the same
-- transaction belong to it. The snapshot is taken at commit (a deferred
-- trigger), so it holds the package as committed.
CREATE OR REPLACE FUNCTION national.version_open(p_env uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_env::text = ANY (string_to_array(COALESCE(current_setting('national.open_versions', true), ''), ','))
$$;
CREATE OR REPLACE FUNCTION national.open_version(p_env uuid) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('national.open_versions', concat_ws(',', NULLIF(current_setting('national.open_versions', true), ''), p_env::text), true)
$$;

CREATE OR REPLACE FUNCTION national.record_configuration_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v integer;
BEGIN
  SELECT configuration_version INTO v FROM national.environments WHERE id = NEW.id;
  IF v IS NOT NULL THEN
    INSERT INTO national.configuration_versions (environment_id, version, configuration, changed_by, change_reason)
    VALUES (NEW.id, v, national.configuration_package(NEW.id),
            NULLIF(current_setting('app.actor_id', true), '')::uuid,
            COALESCE(NULLIF(trim(current_setting('app.change_reason', true)), ''), 'Direct database change by ' || session_user))
    ON CONFLICT (environment_id, version) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;

-- Environment rules: status lifecycle, residency fixed after activation,
-- a new version for every change of the package, and the activation gate.
CREATE OR REPLACE FUNCTION national.check_environment_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pkg_changed boolean;
  c_status text;
  d record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM national.require_change_reason();
    NEW.configuration_version := 1;
    PERFORM national.open_version(NEW.id);
  ELSE
    IF NEW.country_id IS DISTINCT FROM OLD.country_id THEN
      RAISE EXCEPTION 'an environment''s country cannot change; create another environment' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'pending'            AND NEW.status IN ('pending_validation', 'active', 'retired')) OR
         (OLD.status = 'pending_validation' AND NEW.status IN ('pending', 'active', 'retired')) OR
         (OLD.status = 'active'             AND NEW.status IN ('suspended', 'retired')) OR
         (OLD.status = 'suspended'          AND NEW.status IN ('active', 'retired'))) THEN
      RAISE EXCEPTION 'environment status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status IN ('active', 'suspended', 'retired') AND (
         NEW.data_region IS DISTINCT FROM OLD.data_region OR NEW.processing_regions IS DISTINCT FROM OLD.processing_regions OR
         NEW.ai_processing_regions IS DISTINCT FROM OLD.ai_processing_regions OR
         (NEW.cross_border_transfers IS DISTINCT FROM OLD.cross_border_transfers AND NEW.cross_border_transfers <> 'prohibited')) THEN
      RAISE EXCEPTION 'data residency is fixed once an environment has been active; a change needs a planned data move'
        USING ERRCODE = 'check_violation', HINT = 'national.residency_fixed';
    END IF;
    IF OLD.status = 'retired' AND ROW(NEW.*) IS DISTINCT FROM ROW(OLD.*) THEN
      RAISE EXCEPTION 'a retired environment cannot change' USING ERRCODE = 'check_violation';
    END IF;
    pkg_changed := ROW(NEW.name, NEW.default_language, NEW.additional_languages, NEW.default_currency, NEW.time_zones,
                       NEW.deployment_id, NEW.data_region, NEW.configuration, NEW.processing_regions, NEW.ai_processing_regions,
                       NEW.cross_border_transfers, NEW.security_requirements)
               IS DISTINCT FROM
                   ROW(OLD.name, OLD.default_language, OLD.additional_languages, OLD.default_currency, OLD.time_zones,
                       OLD.deployment_id, OLD.data_region, OLD.configuration, OLD.processing_regions, OLD.ai_processing_regions,
                       OLD.cross_border_transfers, OLD.security_requirements);
    IF NEW.configuration_version <> OLD.configuration_version AND pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'the configuration version is assigned by the database' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A package change, or a bump from an availability, jurisdiction or rules change (depth >= 2).
    IF pkg_changed OR NEW.configuration_version <> OLD.configuration_version THEN
      PERFORM national.require_change_reason();
      IF national.version_open(NEW.id) THEN
        NEW.configuration_version := OLD.configuration_version;
      ELSE
        NEW.configuration_version := OLD.configuration_version + 1;
        PERFORM national.open_version(NEW.id);
      END IF;
    END IF;
  END IF;

  -- Localisation: only language packs that exist and are not withdrawn.
  IF NOT EXISTS (SELECT 1 FROM global.language_packs l WHERE l.code = NEW.default_language AND l.status = 'available') THEN
    RAISE EXCEPTION 'default language % has no available language pack', NEW.default_language
      USING ERRCODE = 'check_violation', HINT = 'national.language_unavailable';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.additional_languages) a
              WHERE NOT EXISTS (SELECT 1 FROM global.language_packs l WHERE l.code = a AND l.status IN ('available', 'beta'))) THEN
    RAISE EXCEPTION 'every additional language needs a language pack' USING ERRCODE = 'check_violation', HINT = 'national.language_unavailable';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.time_zones) z WHERE NOT EXISTS (SELECT 1 FROM pg_timezone_names n WHERE n.name = z)) THEN
    RAISE EXCEPTION 'time zones must be IANA names' USING ERRCODE = 'check_violation';
  END IF;

  -- Activation gate (D section 5: a country selection never grants legal permission).
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    SELECT status INTO c_status FROM global.countries WHERE id = NEW.country_id;
    IF c_status IS DISTINCT FROM 'supported' THEN
      RAISE EXCEPTION 'the country is not supported' USING ERRCODE = 'check_violation', HINT = 'national.country_not_supported';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM national.jurisdiction_profiles p JOIN national.jurisdictions j ON j.id = p.jurisdiction_id
       WHERE j.environment_id = NEW.id AND p.review_status = 'approved' AND p.profile_type = 'data_protection'
         AND p.effective_from <= current_date AND (p.effective_until IS NULL OR p.effective_until >= current_date)) THEN
      RAISE EXCEPTION 'national environment % cannot be activated without an approved, effective data-protection profile', NEW.id
        USING ERRCODE = 'check_violation', HINT = 'national.no_approved_profile';
    END IF;
    IF NEW.deployment_id IS NOT NULL THEN
      SELECT status, region INTO d FROM global.deployments WHERE id = NEW.deployment_id;
      IF d.status IS DISTINCT FROM 'active' OR d.region IS DISTINCT FROM NEW.data_region THEN
        RAISE EXCEPTION 'an environment runs on an active deployment in its own data region'
          USING ERRCODE = 'check_violation', HINT = 'national.deployment_mismatch';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- 0002's narrower gate is replaced by the one above.
DROP TRIGGER environments_activation ON national.environments;
CREATE TRIGGER environments_rules BEFORE INSERT OR UPDATE ON national.environments
  FOR EACH ROW EXECUTE FUNCTION national.check_environment_change();
CREATE CONSTRAINT TRIGGER environments_version AFTER INSERT OR UPDATE ON national.environments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION national.record_configuration_version();

-- Changes to availability, jurisdictions and approved rules are part of the package too.
CREATE OR REPLACE FUNCTION national.bump_configuration(p_env uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT national.version_open(p_env) THEN
    UPDATE national.environments SET configuration_version = configuration_version + 1 WHERE id = p_env;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION national.bump_configuration(uuid) FROM PUBLIC;
-- Called by the availability and profile triggers, which run as the caller. Calling it directly only
-- records the current package again as a new version.
GRANT EXECUTE ON FUNCTION national.bump_configuration(uuid) TO thyron_national_admin, thyron_platform_admin;

CREATE OR REPLACE FUNCTION national.availability_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE env uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.environment_id ELSE NEW.environment_id END;
BEGIN
  PERFORM national.require_change_reason();
  PERFORM national.bump_configuration(env);
  RETURN NULL;
END
$$;

-- Platform availability: who verified it and when are recorded by the database.
CREATE OR REPLACE FUNCTION national.check_platform_availability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'verified_available' AND (TG_OP = 'INSERT' OR OLD.status <> 'verified_available') THEN
    NEW.verified_at := now();
    NEW.verified_by := COALESCE(NULLIF(current_setting('app.actor_id', true), '')::uuid, NEW.verified_by);
  ELSIF NEW.status <> 'verified_available' THEN
    NEW.verified_at := NULL;
    NEW.verified_by := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_availability_verify BEFORE INSERT OR UPDATE ON national.platform_availability
  FOR EACH ROW EXECUTE FUNCTION national.check_platform_availability();
CREATE TRIGGER platform_availability_version AFTER INSERT OR UPDATE OR DELETE ON national.platform_availability
  FOR EACH ROW EXECUTE FUNCTION national.availability_changed();

-- Service availability: modules that need legal authorisation are available
-- only where an approved intelligence-law profile is in force.
CREATE OR REPLACE FUNCTION national.check_service_availability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'available'
     AND (SELECT requires_legal_authorisation FROM global.service_modules WHERE code = NEW.module_code)
     AND NOT EXISTS (
       SELECT 1 FROM national.jurisdiction_profiles p JOIN national.jurisdictions j ON j.id = p.jurisdiction_id
        WHERE j.environment_id = NEW.environment_id AND p.review_status = 'approved' AND p.profile_type = 'intelligence_law'
          AND p.effective_from <= current_date AND (p.effective_until IS NULL OR p.effective_until >= current_date)) THEN
    RAISE EXCEPTION 'module % needs an approved intelligence-law profile in this environment', NEW.module_code
      USING ERRCODE = 'check_violation', HINT = 'national.legal_basis_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER service_availability_rules BEFORE INSERT OR UPDATE ON national.service_availability
  FOR EACH ROW EXECUTE FUNCTION national.check_service_availability();
CREATE TRIGGER service_availability_version AFTER INSERT OR UPDATE OR DELETE ON national.service_availability
  FOR EACH ROW EXECUTE FUNCTION national.availability_changed();

-- Jurisdictions: a parent belongs to the same environment.
CREATE OR REPLACE FUNCTION national.check_jurisdiction() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM national.jurisdictions p WHERE p.id = NEW.parent_id AND p.environment_id = NEW.environment_id) THEN
    RAISE EXCEPTION 'a jurisdiction''s parent belongs to the same environment' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.environment_id IS DISTINCT FROM OLD.environment_id THEN
    RAISE EXCEPTION 'a jurisdiction cannot move to another environment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER jurisdictions_rules BEFORE INSERT OR UPDATE ON national.jurisdictions
  FOR EACH ROW EXECUTE FUNCTION national.check_jurisdiction();
CREATE TRIGGER jurisdictions_version AFTER INSERT OR UPDATE ON national.jurisdictions
  FOR EACH ROW EXECUTE FUNCTION national.availability_changed();

-- ---------------------------------------------------------------- the country rules registry
-- draft -> under_review -> approved -> superseded | withdrawn; under_review -> draft
-- (sent back); draft -> withdrawn. Content is fixed once submitted. Only
-- THYRON super administrators approve, recording the counsel who reviewed it;
-- the approver is not the author. Approving a version supersedes the
-- previously approved one.
CREATE OR REPLACE FUNCTION national.check_profile_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE env uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user IN ('thyron_platform_admin', 'thyron_national_admin') THEN
      IF NEW.review_status <> 'draft' THEN
        RAISE EXCEPTION 'a profile starts as a draft' USING ERRCODE = 'check_violation';
      END IF;
      NEW.created_by := NULLIF(current_setting('app.actor_id', true), '')::uuid;
      IF NEW.created_by IS NULL THEN
        RAISE EXCEPTION 'a profile needs its author' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
    IF NEW.version <> COALESCE((SELECT max(version) FROM national.jurisdiction_profiles
                                  WHERE jurisdiction_id = NEW.jurisdiction_id AND profile_type = NEW.profile_type), 0) + 1 THEN
      RAISE EXCEPTION 'profile versions are consecutive' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.jurisdiction_id, NEW.profile_type, NEW.version, NEW.created_by) IS DISTINCT FROM
     ROW(OLD.jurisdiction_id, OLD.profile_type, OLD.version, OLD.created_by) THEN
    RAISE EXCEPTION 'a profile''s identity cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.review_status <> 'draft' AND ROW(NEW.rules, NEW.effective_from, NEW.effective_until) IS DISTINCT FROM
                                      ROW(OLD.rules, OLD.effective_from, OLD.effective_until) THEN
    RAISE EXCEPTION 'a submitted profile cannot be edited; create a new version' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.review_status IS DISTINCT FROM OLD.review_status THEN
    IF NOT (
         (OLD.review_status = 'draft'        AND NEW.review_status IN ('under_review', 'withdrawn')) OR
         (OLD.review_status = 'under_review' AND NEW.review_status IN ('approved', 'draft')) OR
         (OLD.review_status = 'approved'     AND NEW.review_status IN ('superseded', 'withdrawn'))) THEN
      RAISE EXCEPTION 'profile status cannot change from % to %', OLD.review_status, NEW.review_status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.review_status IN ('approved', 'withdrawn') AND OLD.review_status <> 'draft'
       AND current_user IN ('thyron_national_admin', 'thyron_app', 'thyron_worker') THEN
      RAISE EXCEPTION 'only THYRON platform administration approves or withdraws rules' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.review_status = 'approved' THEN
      IF current_user = 'thyron_platform_admin' THEN
        NEW.approved_by := NULLIF(current_setting('app.actor_id', true), '')::uuid;
      END IF;
      NEW.reviewed_at := COALESCE(NEW.reviewed_at, now());
      IF NEW.approved_by IS NOT NULL AND NEW.approved_by = NEW.created_by THEN
        RAISE EXCEPTION 'a profile is approved by someone other than its author' USING ERRCODE = 'check_violation', HINT = 'national.second_person_required';
      END IF;
      UPDATE national.jurisdiction_profiles SET review_status = 'superseded'
       WHERE jurisdiction_id = NEW.jurisdiction_id AND profile_type = NEW.profile_type AND review_status = 'approved' AND id <> NEW.id;
    END IF;
    IF NEW.review_status = 'draft' THEN   -- sent back: the earlier review no longer counts
      NEW.reviewed_by := NULL;
      NEW.reviewed_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER jurisdiction_profiles_rules BEFORE INSERT OR UPDATE ON national.jurisdiction_profiles
  FOR EACH ROW EXECUTE FUNCTION national.check_profile_change();

-- An approved profile, or one leaving approved status, changes the package.
CREATE OR REPLACE FUNCTION national.profile_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.review_status = 'approved') IS DISTINCT FROM (OLD.review_status = 'approved') AND pg_trigger_depth() < 2 THEN
    PERFORM national.bump_configuration((SELECT environment_id FROM national.jurisdictions WHERE id = NEW.jurisdiction_id));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER jurisdiction_profiles_version AFTER UPDATE ON national.jurisdiction_profiles
  FOR EACH ROW EXECUTE FUNCTION national.profile_changed();

-- ---------------------------------------------------------------- row-level security
-- The catalogue stays readable by the application and workers. National
-- administrators see and change their own environment only; THYRON
-- platform administration sees all.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['environments', 'configuration_versions', 'jurisdictions', 'jurisdiction_profiles',
                           'platform_availability', 'service_availability'] LOOP
    EXECUTE format('ALTER TABLE national.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE national.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalogue_read ON national.%I FOR SELECT TO thyron_app, thyron_worker USING (true)', t);
    EXECUTE format('CREATE POLICY owner_all ON national.%I FOR ALL TO thyron_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY platform_admin_all ON national.%I FOR ALL TO thyron_platform_admin USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
CREATE POLICY own_environment ON national.environments FOR ALL TO thyron_national_admin
  USING (id = security.current_environment_id()) WITH CHECK (id = security.current_environment_id());
CREATE POLICY own_environment ON national.configuration_versions FOR SELECT TO thyron_national_admin
  USING (environment_id = security.current_environment_id());
CREATE POLICY own_environment ON national.jurisdictions FOR ALL TO thyron_national_admin
  USING (environment_id = security.current_environment_id()) WITH CHECK (environment_id = security.current_environment_id());
CREATE POLICY own_environment ON national.platform_availability FOR ALL TO thyron_national_admin
  USING (environment_id = security.current_environment_id()) WITH CHECK (environment_id = security.current_environment_id());
CREATE POLICY own_environment ON national.service_availability FOR ALL TO thyron_national_admin
  USING (environment_id = security.current_environment_id()) WITH CHECK (environment_id = security.current_environment_id());
CREATE POLICY own_environment ON national.jurisdiction_profiles FOR ALL TO thyron_national_admin
  USING (EXISTS (SELECT 1 FROM national.jurisdictions j WHERE j.id = jurisdiction_id AND j.environment_id = security.current_environment_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM national.jurisdictions j WHERE j.id = jurisdiction_id AND j.environment_id = security.current_environment_id()));

-- ---------------------------------------------------------------- privileges
GRANT USAGE ON SCHEMA national, global, security, compliance, events TO thyron_national_admin;
GRANT SELECT ON global.countries, global.platforms, global.service_modules, global.language_packs, global.product_versions, global.ai_agents TO thyron_national_admin;
GRANT SELECT ON ALL TABLES IN SCHEMA national TO thyron_national_admin;
GRANT EXECUTE ON FUNCTION national.configuration_package(uuid) TO thyron_national_admin, thyron_platform_admin, thyron_app;
-- National administrators configure; they do not change status, country, deployment or data region.
GRANT UPDATE (name, additional_languages, time_zones, default_currency, configuration, security_requirements,
              processing_regions, ai_processing_regions, cross_border_transfers)
  ON national.environments TO thyron_national_admin;
GRANT INSERT (environment_id, parent_id, code, name, level), UPDATE (parent_id, name, level) ON national.jurisdictions TO thyron_national_admin;
GRANT INSERT (jurisdiction_id, profile_type, version, rules, effective_from, effective_until),
      UPDATE (rules, effective_from, effective_until, review_status) ON national.jurisdiction_profiles TO thyron_national_admin;
GRANT INSERT (environment_id, platform_id, status, note), UPDATE (status, note) ON national.platform_availability TO thyron_national_admin;
GRANT INSERT (environment_id, module_code, status, restriction_note), UPDATE (status, restriction_note) ON national.service_availability TO thyron_national_admin;
GRANT INSERT ON compliance.audit_events, events.outbox TO thyron_national_admin;
CREATE POLICY audit_national_admin_insert ON compliance.audit_events FOR INSERT TO thyron_national_admin WITH CHECK (tenant_id IS NULL);
CREATE POLICY outbox_national_admin_insert ON events.outbox FOR INSERT TO thyron_national_admin WITH CHECK (tenant_id IS NULL);

-- Platform administration manages environments fully (0013 gave it read access to a few columns).
GRANT SELECT, INSERT, UPDATE ON national.environments, national.jurisdictions, national.platform_availability, national.service_availability
  TO thyron_platform_admin;
GRANT SELECT ON national.jurisdiction_profiles, national.configuration_versions TO thyron_platform_admin;
GRANT INSERT (jurisdiction_id, profile_type, version, rules, effective_from, effective_until),
      UPDATE (rules, effective_from, effective_until, review_status, reviewed_by, reviewed_at)
  ON national.jurisdiction_profiles TO thyron_platform_admin;
-- configuration_version is assigned by the database: the environments trigger refuses a direct change.

RESET ROLE;
