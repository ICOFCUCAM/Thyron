-- THYRON database migration 0004: contracts, licences, entitlements and billing.
-- Implements source E sections 4, 6, 9 and 17 (ADR-0004, resolves R-10).
SET ROLE thyron_owner;

CREATE TABLE commercial.contracts (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES organisation.tenants(id),
    reference            text NOT NULL,
    contract_type        text NOT NULL CHECK (contract_type IN ('master_services', 'programme', 'agency_partner', 'enterprise', 'pilot')),
    status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'negotiation', 'signed', 'active', 'expired', 'terminated')),
    approval_authority   text NOT NULL CHECK (approval_authority IN (
                           'commercial_management', 'commercial_and_legal', 'executive_and_legal',
                           'board_or_delegated', 'board', 'executive_legal_security')),
    approved_by          text,
    signed_at            timestamptz,
    term_start           date,
    term_end             date,
    currency             char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
    total_contract_value_minor bigint CHECK (total_contract_value_minor >= 0),
    created_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, reference),
    UNIQUE (id, tenant_id),
    CHECK (term_end IS NULL OR term_start IS NULL OR term_end > term_start),
    CHECK (status NOT IN ('signed', 'active') OR (signed_at IS NOT NULL AND approved_by IS NOT NULL))
);

CREATE TABLE commercial.contract_amendments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    contract_id   uuid NOT NULL,
    amendment_no  integer NOT NULL CHECK (amendment_no >= 1),
    effective_at  date NOT NULL,
    summary       text NOT NULL,
    approved_by   text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (contract_id, amendment_no),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id)
);

-- The 14 programme documents of E section 9.1.
CREATE TABLE commercial.contract_documents (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    contract_id   uuid NOT NULL,
    document_type text NOT NULL CHECK (document_type IN (
                    'master_services_agreement', 'software_licence_agreement', 'statement_of_work',
                    'implementation_acceptance_schedule', 'data_processing_agreement',
                    'security_data_residency_schedule', 'service_level_agreement',
                    'maintenance_support_agreement', 'infrastructure_hosting_schedule',
                    'training_knowledge_transfer_schedule', 'change_control_procedure',
                    'business_continuity_dr_schedule', 'audit_compliance_schedule',
                    'exit_transition_schedule')),
    version       integer NOT NULL DEFAULT 1,
    storage_key   text NOT NULL,
    content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (contract_id, document_type, version),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id)
);

-- Licences. A perpetual licence never has an end date and so never expires
-- automatically (E section 17); a subscription runs for 12, 36 or 60 months.
CREATE TABLE commercial.licences (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    contract_id        uuid NOT NULL,
    licence_model      text NOT NULL CHECK (licence_model IN ('subscription', 'perpetual')),
    edition            text NOT NULL CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    licensed_entity    text NOT NULL,
    licensed_version_scope text,
    term_months        smallint,
    term_start         date NOT NULL,
    term_end           date,
    exclusive          boolean NOT NULL DEFAULT false,
    transferable       boolean NOT NULL DEFAULT false,
    status             text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended', 'terminated')),
    created_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CONSTRAINT licence_term_rules CHECK (
      (licence_model = 'perpetual' AND term_end IS NULL AND term_months IS NULL AND licensed_version_scope IS NOT NULL)
      OR
      (licence_model = 'subscription' AND term_months IN (12, 36, 60)
         AND term_end = (term_start + make_interval(months => term_months))::date)
    )
);

-- Exclusive, transferable or perpetual national licences need board approval
-- on the contract (E section 16).
CREATE OR REPLACE FUNCTION commercial.check_licence_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE authority text;
BEGIN
  SELECT approval_authority INTO authority FROM commercial.contracts WHERE id = NEW.contract_id;
  IF (NEW.exclusive OR NEW.transferable OR (NEW.licence_model = 'perpetual' AND NEW.edition IN ('national', 'sovereign')))
     AND authority <> 'board' THEN
    RAISE EXCEPTION 'exclusive, transferable or perpetual national licences require board approval'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER licences_approval BEFORE INSERT OR UPDATE ON commercial.licences
  FOR EACH ROW EXECUTE FUNCTION commercial.check_licence_approval();

-- Licence entitlements (E section 4.3): one row per licence.
CREATE TABLE commercial.licence_entitlements (
    licence_id           uuid PRIMARY KEY,
    tenant_id            uuid NOT NULL,
    jurisdictions        text[] NOT NULL,
    environments         smallint NOT NULL CHECK (environments >= 1),
    institutional_users  integer NOT NULL CHECK (institutional_users >= 1),
    connected_accounts   integer NOT NULL DEFAULT 0 CHECK (connected_accounts >= 0),
    api_requests_per_minute integer NOT NULL DEFAULT 600 CHECK (api_requests_per_minute > 0),
    data_limits          jsonb NOT NULL DEFAULT '{}',
    deployment_model     text NOT NULL CHECK (deployment_model IN ('vendor_operated', 'customer_operated', 'hybrid')),
    affiliates           text[] NOT NULL DEFAULT '{}',
    subcontracting_rights text,
    partner_rights       text,
    renewal_terms        text,
    support_entitlement  text NOT NULL,
    audit_rights         text NOT NULL,
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id)
);

-- Backend-enforced module entitlements (E section 6). workspace_id NULL means
-- tenant-wide.
CREATE TABLE commercial.module_entitlements (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    licence_id    uuid NOT NULL,
    module_code   text NOT NULL REFERENCES global.service_modules(code),
    workspace_id  uuid,
    enabled       boolean NOT NULL DEFAULT true,
    limits        jsonb NOT NULL DEFAULT '{}',
    activated_at  timestamptz NOT NULL DEFAULT now(),
    deactivated_at timestamptz,
    UNIQUE NULLS NOT DISTINCT (tenant_id, module_code, workspace_id),
    FOREIGN KEY (licence_id, tenant_id)   REFERENCES commercial.licences(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    CHECK (deactivated_at IS NULL OR NOT enabled)
);

-- True when the current tenant (and workspace, if set) may use a module, under
-- an active licence that has not ended.
CREATE OR REPLACE FUNCTION security.module_enabled(p_module text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM commercial.module_entitlements e
      JOIN commercial.licences l ON l.id = e.licence_id
     WHERE e.tenant_id = security.current_tenant_id()
       AND e.module_code = p_module
       AND e.enabled
       AND (e.workspace_id IS NULL OR e.workspace_id = security.current_workspace_id())
       AND l.status = 'active'
       AND l.term_start <= current_date
       AND (l.term_end IS NULL OR l.term_end > current_date)
  )
$$;
GRANT EXECUTE ON FUNCTION security.module_enabled(text) TO thyron_app, thyron_worker;

CREATE TABLE commercial.maintenance_periods (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    licence_id      uuid NOT NULL,
    fee_percentage  numeric(5,2) NOT NULL CHECK (fee_percentage > 0 AND fee_percentage <= 100),
    period_start    date NOT NULL,
    period_end      date NOT NULL,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'lapsed', 'renewed', 'cancelled')),
    CHECK (period_end > period_start),
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id)
);

-- Deployment registration: exactly where data is stored, processed, backed up
-- and accessed (E section 3.3).
CREATE TABLE commercial.deployment_registrations (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL,
    licence_id            uuid NOT NULL,
    deployment_model      text NOT NULL CHECK (deployment_model IN ('vendor_operated', 'customer_operated', 'hybrid')),
    technical_mode        text NOT NULL CHECK (technical_mode IN ('shared_cloud', 'dedicated_cloud', 'private', 'hybrid')),
    global_deployment_id  uuid REFERENCES global.deployments(id),
    data_storage_locations text[] NOT NULL CHECK (cardinality(data_storage_locations) > 0),
    processing_locations   text[] NOT NULL CHECK (cardinality(processing_locations) > 0),
    backup_locations       text[] NOT NULL CHECK (cardinality(backup_locations) > 0),
    access_locations       text[] NOT NULL CHECK (cardinality(access_locations) > 0),
    ai_processing_locations text[] NOT NULL DEFAULT '{}',
    customer_managed_keys  boolean NOT NULL DEFAULT false,
    registered_at          timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id),
    CHECK (
      (deployment_model = 'vendor_operated'   AND technical_mode IN ('shared_cloud', 'dedicated_cloud')) OR
      (deployment_model = 'customer_operated' AND technical_mode = 'private') OR
      (deployment_model = 'hybrid'            AND technical_mode = 'hybrid')
    )
);

CREATE TABLE commercial.usage_limits (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    licence_id      uuid NOT NULL,
    metric          text NOT NULL CHECK (metric IN (
                      'connected_accounts', 'ai_tokens', 'images_generated', 'video_minutes',
                      'storage_gb', 'monitoring_items', 'publishing_operations', 'api_requests',
                      'private_infrastructure_hours')),
    period          text NOT NULL CHECK (period IN ('instant', 'day', 'month', 'year')),
    contracted_limit numeric NOT NULL CHECK (contracted_limit >= 0),
    alert_threshold_pct smallint NOT NULL DEFAULT 80 CHECK (alert_threshold_pct BETWEEN 1 AND 100),
    hard_limit      boolean NOT NULL DEFAULT true,
    UNIQUE (licence_id, metric, period),
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id)
);

CREATE TABLE commercial.usage_records (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES organisation.tenants(id),
    metric      text NOT NULL,
    quantity    numeric NOT NULL CHECK (quantity >= 0),
    workspace_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_records_lookup ON commercial.usage_records (tenant_id, metric, recorded_at);

-- Usage against each limit for the current period; the metering service reads
-- this before accepting work, so usage never silently exceeds the entitlement.
CREATE VIEW commercial.usage_status WITH (security_invoker = true) AS
SELECT l.tenant_id, l.licence_id, l.metric, l.period, l.contracted_limit, l.alert_threshold_pct, l.hard_limit,
       COALESCE(SUM(r.quantity), 0) AS used,
       COALESCE(SUM(r.quantity), 0) >= l.contracted_limit AS limit_reached,
       COALESCE(SUM(r.quantity), 0) >= l.contracted_limit * l.alert_threshold_pct / 100.0 AS alert
  FROM commercial.usage_limits l
  LEFT JOIN commercial.usage_records r
    ON r.tenant_id = l.tenant_id AND r.metric = l.metric
   AND r.recorded_at >= CASE l.period
         WHEN 'day'   THEN date_trunc('day', now())
         WHEN 'month' THEN date_trunc('month', now())
         WHEN 'year'  THEN date_trunc('year', now())
         ELSE '-infinity'::timestamptz END
 GROUP BY l.tenant_id, l.licence_id, l.metric, l.period, l.contracted_limit, l.alert_threshold_pct, l.hard_limit;

-- Programme milestones (E section 9.4).
CREATE TABLE commercial.contract_milestones (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL,
    contract_id           uuid NOT NULL,
    sequence              smallint NOT NULL,
    name                  text NOT NULL,
    payment_percentage    numeric(5,2) NOT NULL CHECK (payment_percentage >= 0 AND payment_percentage <= 100),
    acceptance_criteria   text NOT NULL,
    payment_requires_acceptance boolean NOT NULL DEFAULT true,
    accepted_at           timestamptz,
    accepted_by           text,
    UNIQUE (contract_id, sequence),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id),
    CHECK ((accepted_at IS NULL) = (accepted_by IS NULL))
);

CREATE TABLE commercial.sla_commitments (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL,
    contract_id        uuid NOT NULL,
    metric             text NOT NULL,
    target             text NOT NULL,
    measurement_period text NOT NULL,
    service_credit     text,
    FOREIGN KEY (contract_id, tenant_id) REFERENCES commercial.contracts(id, tenant_id)
);

CREATE TABLE commercial.renewal_alerts (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    licence_id  uuid NOT NULL,
    due_at      date NOT NULL,
    status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'renewed', 'lapsed')),
    FOREIGN KEY (licence_id, tenant_id) REFERENCES commercial.licences(id, tenant_id)
);

CREATE TABLE commercial.data_export_requests (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES organisation.tenants(id),
    requested_by        uuid NOT NULL,
    termination_related boolean NOT NULL DEFAULT false,
    scope               text NOT NULL DEFAULT 'full',
    format              text NOT NULL DEFAULT 'jsonl+files' CHECK (format IN ('jsonl+files', 'csv+files', 'sql_dump')),
    status              text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'in_progress', 'delivered', 'failed')),
    manifest_sha256     char(64),
    requested_at        timestamptz NOT NULL DEFAULT now(),
    delivered_at        timestamptz,
    CHECK (status <> 'delivered' OR (delivered_at IS NOT NULL AND manifest_sha256 IS NOT NULL))
);

-- ------------------------------------------------------------- billing
CREATE TABLE billing.invoices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    contract_id   uuid NOT NULL,
    licence_id    uuid,
    milestone_id  uuid,
    invoice_type  text NOT NULL CHECK (invoice_type IN ('licence', 'maintenance', 'module', 'implementation', 'managed_service', 'usage', 'infrastructure')),
    amount_minor  bigint NOT NULL CHECK (amount_minor >= 0),
    currency      char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    issued_at     timestamptz NOT NULL DEFAULT now(),
    due_at        date NOT NULL,
    status        text NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'paid', 'void', 'overdue')),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (contract_id, tenant_id)  REFERENCES commercial.contracts(id, tenant_id),
    FOREIGN KEY (licence_id, tenant_id)   REFERENCES commercial.licences(id, tenant_id),
    FOREIGN KEY (milestone_id, tenant_id) REFERENCES commercial.contract_milestones(id, tenant_id)
);

-- A milestone invoice is refused until the milestone is accepted, where the
-- contract makes acceptance a payment condition (E section 9.4).
CREATE OR REPLACE FUNCTION billing.check_milestone_acceptance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE m record;
BEGIN
  IF NEW.milestone_id IS NOT NULL AND NEW.status <> 'draft' THEN
    SELECT payment_requires_acceptance, accepted_at INTO m
      FROM commercial.contract_milestones WHERE id = NEW.milestone_id;
    IF m.payment_requires_acceptance AND m.accepted_at IS NULL THEN
      RAISE EXCEPTION 'milestone % has not been accepted; it cannot be invoiced', NEW.milestone_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_milestone BEFORE INSERT OR UPDATE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.check_milestone_acceptance();

CREATE TABLE billing.payments (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    invoice_id   uuid NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    currency     char(3) NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (invoice_id, tenant_id) REFERENCES billing.invoices(id, tenant_id)
);

RESET ROLE;
