-- THYRON database migration 0002: global control plane and national configuration plane.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- global
CREATE TABLE global.countries (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    iso_code   char(2) NOT NULL UNIQUE CHECK (iso_code ~ '^[A-Z]{2}$'),
    name       text NOT NULL,
    status     text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'supported', 'suspended', 'withdrawn')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE global.product_versions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version     text NOT NULL UNIQUE CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
    channel     text NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable', 'lts', 'preview')),
    released_at timestamptz,
    end_of_support date,
    notes       text
);

-- Unified module catalogue (specification 02, section 9.4).
CREATE TABLE global.service_modules (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z_]*$'),
    name        text NOT NULL,
    category    text NOT NULL CHECK (category IN ('intelligence', 'operations', 'communications', 'governance', 'platform', 'integration')),
    requires_legal_authorisation boolean NOT NULL DEFAULT false,
    version     text NOT NULL DEFAULT '1.0.0',
    status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'preview', 'deprecated', 'withdrawn'))
);

INSERT INTO global.service_modules (code, name, category, requires_legal_authorisation) VALUES
  ('platform_admin',    'Enterprise Administration',               'platform',       false),
  ('psi',               'Public Source Intelligence',              'intelligence',   false),
  ('threat_detection',  'Digital Threat Detection',                'intelligence',   false),
  ('crime_intel',       'Digital Crime Intelligence Support',      'intelligence',   true),
  ('media_monitoring',  'Media and Information Monitoring',        'intelligence',   false),
  ('evidence',          'Digital Evidence Management',             'operations',     false),
  ('incident',          'Incident Management and Coordination',    'operations',     false),
  ('comms_ops',         'Institutional Communications Operations', 'communications', false),
  ('analytics',         'Advanced Analytics and Reporting',        'governance',     false),
  ('governance',        'Enterprise Governance and Audit',         'governance',     false),
  ('integration',       'API and Integration Services',            'integration',    false);

-- AI agent registry (specification 03). Tools are allow-listed per agent.
CREATE TABLE global.ai_agents (
    code          text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]*$'),
    name          text NOT NULL,
    responsibility text NOT NULL,
    allowed_tools text[] NOT NULL DEFAULT '{}',
    may_publish   boolean NOT NULL DEFAULT false CHECK (may_publish = false),
    status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'))
);

INSERT INTO global.ai_agents (code, name, responsibility, allowed_tools) VALUES
  ('executive_supervisor',  'Executive Supervisor',              'Task coordination',                                   '{task.create,task.assign,task.read}'),
  ('research',              'Research',                          'Public information research',                         '{source.search,source.read}'),
  ('verification',          'Verification',                      'Source and factual checks',                           '{source.read,claim.check}'),
  ('policy_documentation',  'Policy Documentation',              'Policy explanations',                                 '{source.read,draft.write}'),
  ('content',               'Content',                           'Draft production',                                    '{draft.write}'),
  ('graphics',              'Graphics',                          'Visual production',                                   '{media.generate}'),
  ('video',                 'Video',                             'Video production',                                    '{media.generate}'),
  ('editorial',             'Editorial',                         'Quality and disclosure checks',                       '{draft.read,review.comment}'),
  ('publishing_preparation','Publishing Preparation',            'Format and validate approved content',                '{draft.read,format.validate}'),
  ('monitoring',            'Monitoring',                        'Public information monitoring',                       '{source.read,observation.write}'),
  ('engagement',            'Engagement',                        'Public enquiry assistance',                           '{enquiry.read,draft.write}'),
  ('analytics',             'Analytics',                         'Reports and metrics',                                 '{metrics.read,report.write}'),
  ('compliance_advisory',   'Compliance Checking (advisory)',    'Flags platform and legal requirements; cannot approve','{draft.read,rule.check}');

-- Platform-level deployments (clusters and regions), not customer contracts.
CREATE TABLE global.deployments (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code            text NOT NULL UNIQUE,
    deployment_mode text NOT NULL CHECK (deployment_mode IN ('shared_cloud', 'dedicated_cloud', 'private', 'hybrid')),
    region          text NOT NULL,
    product_version_id uuid REFERENCES global.product_versions(id),
    status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'maintenance', 'retired')),
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- Connector registry (specification 04, section 7).
CREATE TABLE global.platforms (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code         text NOT NULL UNIQUE,
    name         text NOT NULL,
    capabilities jsonb NOT NULL DEFAULT '{}',
    condition    text NOT NULL,
    status       text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'pending_approval', 'suspended'))
);

INSERT INTO global.platforms (code, name, capabilities, condition, status) VALUES
  ('facebook',  'Facebook Pages',                  '{"publish": true, "metrics": true}',                 'Integration target',   'pending_approval'),
  ('instagram', 'Instagram professional accounts', '{"publish": true, "metrics": true}',                 'Integration target',   'pending_approval'),
  ('x',         'X',                               '{"publish": true, "public_data": true}',             'API access dependent', 'pending_approval'),
  ('linkedin',  'LinkedIn organisation pages',     '{"publish": true, "metrics": true}',                 'Permission dependent', 'pending_approval'),
  ('tiktok',    'TikTok',                          '{"publish_video": true}',                            'Approval dependent',   'pending_approval'),
  ('youtube',   'YouTube',                         '{"publish_video": true, "channel_management": true}','Quota dependent',      'pending_approval');

-- ---------------------------------------------------------------- national
CREATE TABLE national.environments (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    country_id            uuid NOT NULL REFERENCES global.countries(id),
    name                  text NOT NULL,
    default_language      text NOT NULL CHECK (default_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    additional_languages  text[] NOT NULL DEFAULT '{}',
    default_currency      char(3) CHECK (default_currency ~ '^[A-Z]{3}$'),
    time_zones            text[] NOT NULL DEFAULT '{}',
    deployment_id         uuid REFERENCES global.deployments(id),
    data_region           text,
    configuration         jsonb NOT NULL DEFAULT '{}',
    configuration_version integer NOT NULL DEFAULT 1 CHECK (configuration_version >= 1),
    status                text NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'pending_validation', 'active', 'suspended', 'retired')),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (country_id, name)
);
CREATE TRIGGER environments_touch BEFORE UPDATE ON national.environments
  FOR EACH ROW EXECUTE FUNCTION security.touch_updated_at();

-- Every configuration change is kept as a version (configuration packages, F section 1).
CREATE TABLE national.configuration_versions (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    environment_id   uuid NOT NULL REFERENCES national.environments(id),
    version          integer NOT NULL,
    configuration    jsonb NOT NULL,
    changed_by       uuid,
    change_reason    text NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (environment_id, version)
);

CREATE TABLE national.jurisdictions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    environment_id uuid NOT NULL REFERENCES national.environments(id),
    parent_id      uuid REFERENCES national.jurisdictions(id),
    code           text NOT NULL,
    name           text NOT NULL,
    level          text NOT NULL CHECK (level IN ('supranational', 'national', 'state', 'province', 'region', 'district', 'municipality')),
    UNIQUE (environment_id, code)
);

-- Versioned compliance profiles: the country rules registry (B section 6, D section 5).
-- A profile is configuration, not a legal approval: it becomes usable only once
-- qualified counsel has approved it (C section 8.5).
CREATE TABLE national.jurisdiction_profiles (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction_id uuid NOT NULL REFERENCES national.jurisdictions(id),
    profile_type    text NOT NULL CHECK (profile_type IN ('election', 'political_advertising', 'campaign_finance', 'privacy', 'data_protection', 'platform_rules', 'accessibility', 'records', 'intelligence_law', 'evidence')),
    version         integer NOT NULL CHECK (version >= 1),
    rules           jsonb NOT NULL DEFAULT '{}',
    review_status   text NOT NULL DEFAULT 'draft' CHECK (review_status IN ('draft', 'under_review', 'approved', 'superseded', 'withdrawn')),
    reviewed_by     text,
    reviewed_at     timestamptz,
    effective_from  date,
    effective_until date,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (jurisdiction_id, profile_type, version),
    CHECK (review_status <> 'approved' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND effective_from IS NOT NULL))
);

CREATE TABLE national.platform_availability (
    environment_id uuid NOT NULL REFERENCES national.environments(id),
    platform_id    uuid NOT NULL REFERENCES global.platforms(id),
    status         text NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified_available', 'restricted', 'unavailable')),
    verified_at    timestamptz,
    PRIMARY KEY (environment_id, platform_id)
);

CREATE TABLE national.service_availability (
    environment_id uuid NOT NULL REFERENCES national.environments(id),
    module_code    text NOT NULL REFERENCES global.service_modules(code),
    status         text NOT NULL DEFAULT 'unavailable' CHECK (status IN ('available', 'restricted', 'unavailable')),
    restriction_note text,
    PRIMARY KEY (environment_id, module_code)
);

-- An environment can be activated only when at least one approved
-- jurisdiction profile exists for it (a country selection never grants legal
-- permission automatically: D section 5).
CREATE OR REPLACE FUNCTION national.check_activation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active') THEN
    IF NOT EXISTS (
      SELECT 1 FROM national.jurisdiction_profiles p
      JOIN national.jurisdictions j ON j.id = p.jurisdiction_id
      WHERE j.environment_id = NEW.id AND p.review_status = 'approved'
    ) THEN
      RAISE EXCEPTION 'national environment % cannot be activated without an approved jurisdiction profile', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER environments_activation BEFORE INSERT OR UPDATE OF status ON national.environments
  FOR EACH ROW EXECUTE FUNCTION national.check_activation();

-- Catalogue tables are readable by the application and workers; only the
-- global administration path (thyron_owner migrations or a dedicated admin
-- service) may change them.
GRANT SELECT ON ALL TABLES IN SCHEMA global, national TO thyron_app, thyron_worker;

RESET ROLE;
