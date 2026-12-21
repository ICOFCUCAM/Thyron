-- THYRON database migration 0005: account control plane, content, AI tasks,
-- editorial review and publishing (Institutional Communications Operations).
SET ROLE thyron_owner;

-- ------------------------------------------------------------- accounts
CREATE TABLE accounts.social_accounts (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL,
    workspace_id        uuid NOT NULL,
    platform_id         uuid NOT NULL REFERENCES global.platforms(id),
    external_account_id text,
    account_name        text NOT NULL,
    account_type        text NOT NULL CHECK (account_type IN ('official_page', 'organisation_profile', 'channel', 'professional_account')),
    public_identity     text NOT NULL,
    ownership_status    text NOT NULL DEFAULT 'pending' CHECK (ownership_status IN ('pending', 'verified', 'rejected')),
    connection_status   text NOT NULL DEFAULT 'disconnected' CHECK (connection_status IN ('disconnected', 'connected', 'expired', 'revoked', 'suspended')),
    publishing_limits   jsonb NOT NULL DEFAULT '{}',
    publishing_suspended boolean NOT NULL DEFAULT false,  -- per-account kill switch (specification 23)
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (platform_id, external_account_id),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE TRIGGER social_accounts_touch BEFORE UPDATE ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION security.touch_updated_at();

CREATE TABLE accounts.ownership_verifications (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    account_id   uuid NOT NULL,
    method       text NOT NULL CHECK (method IN ('platform_admin_role', 'oauth_owner_confirmation', 'signed_declaration', 'domain_verification')),
    evidence_ref text NOT NULL,
    decision     text NOT NULL CHECK (decision IN ('verified', 'rejected')),
    verified_by  uuid NOT NULL,
    verified_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (account_id, tenant_id) REFERENCES accounts.social_accounts(id, tenant_id)
);

-- Credentials never live here: token_reference points into the encrypted
-- vault (specification 08, section 5). The check refuses anything that looks
-- like a raw bearer token rather than a vault path.
CREATE TABLE accounts.authorisations (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    account_id      uuid NOT NULL,
    token_reference text NOT NULL CHECK (token_reference ~ '^vault://[a-z0-9/_-]+$'),
    scopes          text[] NOT NULL,
    expires_at      timestamptz,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked')),
    revoked_at      timestamptz,
    revoked_by      uuid,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
    FOREIGN KEY (account_id, tenant_id) REFERENCES accounts.social_accounts(id, tenant_id)
);

CREATE TABLE accounts.health_checks (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    account_id   uuid NOT NULL,
    status       text NOT NULL CHECK (status IN ('healthy', 'degraded', 'token_expiring', 'permission_lost', 'unreachable')),
    detail       text,
    checked_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (account_id, tenant_id) REFERENCES accounts.social_accounts(id, tenant_id)
);

-- ------------------------------------------------------------- content
CREATE TABLE content.assets (
    id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   uuid NOT NULL,
    workspace_id                uuid NOT NULL,
    content_type                text NOT NULL CHECK (content_type IN (
                                  'policy_article', 'public_statement', 'press_release', 'infographic',
                                  'educational_video', 'short_video', 'public_announcement', 'event_notice',
                                  'fact_sheet', 'faq', 'public_information', 'report')),
    responsible_organisation_id uuid NOT NULL,
    status                      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'withdrawn', 'archived')),
    created_by                  uuid REFERENCES identity.users(id),
    created_at                  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    FOREIGN KEY (responsible_organisation_id, tenant_id) REFERENCES organisation.organisations(id, tenant_id)
);

CREATE TABLE content.versions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    asset_id       uuid NOT NULL,
    version_number integer NOT NULL CHECK (version_number >= 1),
    title          text,
    body           text,
    language       text NOT NULL,
    ai_generated   boolean NOT NULL DEFAULT false,
    ai_task_id     uuid,
    disclosure_label text,
    created_by     uuid REFERENCES identity.users(id),
    content_sha256 char(64) GENERATED ALWAYS AS (
                     encode(digest(coalesce(title, '') || E'\x1f' || coalesce(body, ''), 'sha256'), 'hex')) STORED,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (asset_id, version_number),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    -- AI-generated content must carry a disclosure label (A section 7 B).
    CHECK (NOT ai_generated OR disclosure_label IS NOT NULL)
);

-- Versions are immutable once written: a change is a new version.
CREATE TRIGGER versions_immutable BEFORE UPDATE OR DELETE ON content.versions
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE content.sources (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL,
    workspace_id        uuid NOT NULL,
    version_id          uuid NOT NULL,
    source_url          text,
    source_title        text,
    publisher           text,
    retrieved_at        timestamptz,
    verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'disputed', 'rejected')),
    verified_by         uuid,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (source_url IS NOT NULL OR source_title IS NOT NULL),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id)
);

CREATE TABLE content.media_assets (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    asset_id         uuid NOT NULL,
    storage_key      text NOT NULL,
    media_type       text NOT NULL CHECK (media_type IN ('image', 'video', 'audio', 'document')),
    content_sha256   char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    ai_generated     boolean NOT NULL DEFAULT false,
    disclosure_label text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    CHECK (NOT ai_generated OR disclosure_label IS NOT NULL)
);

-- ------------------------------------------------------------- ai
-- AI task lifecycle (F section 8) with FAILED and CANCELLED added.
CREATE TABLE ai.tasks (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL,
    workspace_id   uuid NOT NULL,
    task_type      text NOT NULL,
    agent_code     text NOT NULL REFERENCES global.ai_agents(code),
    status         text NOT NULL DEFAULT 'created' CHECK (status IN (
                     'created', 'validating', 'queued', 'executing', 'review_required',
                     'approved', 'rejected', 'completed', 'failed', 'cancelled')),
    requested_by   uuid NOT NULL,
    model_provider text,
    model_name     text,
    input_ref      text,
    output_ref     text,
    token_budget   integer CHECK (token_budget > 0),
    usage          jsonb NOT NULL DEFAULT '{}',
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE OR REPLACE FUNCTION ai.check_task_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE allowed text[];
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  allowed := CASE OLD.status
    WHEN 'created'         THEN ARRAY['validating', 'cancelled']
    WHEN 'validating'      THEN ARRAY['queued', 'failed', 'cancelled']
    WHEN 'queued'          THEN ARRAY['executing', 'cancelled']
    WHEN 'executing'       THEN ARRAY['review_required', 'completed', 'failed']
    WHEN 'review_required' THEN ARRAY['approved', 'rejected']
    WHEN 'approved'        THEN ARRAY['completed']
    WHEN 'rejected'        THEN ARRAY['completed']
    ELSE ARRAY[]::text[] END;
  IF NOT NEW.status = ANY (allowed) THEN
    RAISE EXCEPTION 'AI task cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER tasks_transition BEFORE UPDATE OF status ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_task_transition();

CREATE TABLE ai.execution_logs (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    task_id      uuid NOT NULL,
    step         text NOT NULL,
    tool         text,
    model        text,
    input_tokens integer,
    output_tokens integer,
    outcome      text NOT NULL CHECK (outcome IN ('ok', 'blocked_by_policy', 'tool_denied', 'error')),
    detail       jsonb NOT NULL DEFAULT '{}',
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id)
);
CREATE TRIGGER execution_logs_append_only BEFORE UPDATE OR DELETE ON ai.execution_logs
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ------------------------------------------------------------- editorial
CREATE TABLE editorial.review_requests (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    version_id   uuid NOT NULL,
    requested_by uuid NOT NULL,
    status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided', 'cancelled')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id)
);

CREATE TABLE editorial.approvals (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    version_id       uuid NOT NULL,
    version_sha256   char(64) NOT NULL,
    reviewer_id      uuid NOT NULL REFERENCES identity.users(id),
    decision         text NOT NULL CHECK (decision IN ('approved', 'rejected', 'changes_requested')),
    reviewer_comment text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (version_id, tenant_id) REFERENCES content.versions(id, tenant_id)
);

-- An approval binds the exact version text (C section 7.5) and follows the
-- two-person rule: the author of a version cannot approve it.
CREATE OR REPLACE FUNCTION editorial.check_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  SELECT content_sha256, created_by INTO v FROM content.versions WHERE id = NEW.version_id;
  IF v.content_sha256 <> NEW.version_sha256 THEN
    RAISE EXCEPTION 'approval does not match the current text of version %', NEW.version_id USING ERRCODE = 'check_violation';
  END IF;
  IF v.created_by IS NOT NULL AND v.created_by = NEW.reviewer_id THEN
    RAISE EXCEPTION 'the author of a version cannot approve it (two-person rule)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER approvals_check BEFORE INSERT ON editorial.approvals
  FOR EACH ROW EXECUTE FUNCTION editorial.check_approval();
CREATE TRIGGER approvals_append_only BEFORE UPDATE OR DELETE ON editorial.approvals
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ------------------------------------------------------------- publishing
-- One shared item sent through several official channels is one coordinated
-- campaign with transparent attribution (A section 4).
CREATE TABLE publishing.campaigns (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL,
    workspace_id          uuid NOT NULL,
    name                  text NOT NULL,
    attribution_statement text NOT NULL CHECK (length(attribution_statement) > 0),
    paid_advertising      boolean NOT NULL DEFAULT false,
    sponsor_disclosure    text,
    created_by            uuid NOT NULL,
    created_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id),
    CHECK (NOT paid_advertising OR sponsor_disclosure IS NOT NULL)
);

CREATE TABLE publishing.jobs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL,
    workspace_id    uuid NOT NULL,
    campaign_id     uuid,
    version_id      uuid NOT NULL,
    account_id      uuid NOT NULL,
    approval_id     uuid NOT NULL,
    idempotency_key text NOT NULL,
    status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled')),
    scheduled_at    timestamptz,
    created_by      uuid NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, idempotency_key),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (version_id, tenant_id)  REFERENCES content.versions(id, tenant_id),
    FOREIGN KEY (account_id, tenant_id)  REFERENCES accounts.social_accounts(id, tenant_id),
    FOREIGN KEY (approval_id, tenant_id) REFERENCES editorial.approvals(id, tenant_id),
    FOREIGN KEY (campaign_id, tenant_id) REFERENCES publishing.campaigns(id, tenant_id)
);

-- No unapproved publication (S-004): the approval must be an 'approved'
-- decision on this exact version; the account must be verified, connected and
-- in the same workspace; and the module must be licensed.
CREATE OR REPLACE FUNCTION publishing.check_job() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE a record; acc record;
BEGIN
  SELECT version_id, decision INTO a FROM editorial.approvals WHERE id = NEW.approval_id;
  IF a.version_id IS DISTINCT FROM NEW.version_id OR a.decision <> 'approved' THEN
    RAISE EXCEPTION 'publishing requires an approval of this exact version' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT workspace_id, ownership_status, connection_status, publishing_suspended INTO acc
    FROM accounts.social_accounts WHERE id = NEW.account_id;
  IF acc.publishing_suspended OR EXISTS (
       SELECT 1 FROM organisation.tenants t WHERE t.id = NEW.tenant_id AND t.publishing_suspended) THEN
    RAISE EXCEPTION 'publishing is suspended for this tenant or account' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF acc.workspace_id <> NEW.workspace_id THEN
    RAISE EXCEPTION 'account belongs to another workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF acc.ownership_status <> 'verified' OR acc.connection_status <> 'connected' THEN
    RAISE EXCEPTION 'account is not verified and connected' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT security.module_enabled('comms_ops') THEN
    RAISE EXCEPTION 'module comms_ops is not licensed for this tenant or workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER jobs_check BEFORE INSERT ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION publishing.check_job();

CREATE TABLE publishing.attempts (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    job_id       uuid NOT NULL,
    attempt_no   smallint NOT NULL CHECK (attempt_no BETWEEN 1 AND 10),
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    outcome      text CHECK (outcome IN ('succeeded', 'failed', 'ambiguous')),
    error        text,
    UNIQUE (job_id, attempt_no),
    FOREIGN KEY (job_id, tenant_id) REFERENCES publishing.jobs(id, tenant_id)
);

CREATE TABLE publishing.receipts (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    job_id           uuid NOT NULL UNIQUE,
    external_post_id text NOT NULL,
    published_at     timestamptz NOT NULL,
    withdrawn_at     timestamptz,
    withdrawn_by     uuid,
    FOREIGN KEY (job_id, tenant_id) REFERENCES publishing.jobs(id, tenant_id)
);

RESET ROLE;
