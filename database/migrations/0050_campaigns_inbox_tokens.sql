-- THYRON database migration 0050 (M21 workstream C; review items 164-167,
-- 169, 170): the campaign planner, scheduled token refresh for connected
-- accounts, the social inbox of the institution's own official accounts,
-- and a correction published to every platform in one action.
--
--   * publishing.campaign_plans: a campaign's objectives (with the metric
--     each is measured by), the audiences it addresses (described groups,
--     never individuals: no identifier of a person is accepted), its dates
--     and status; publishing.campaign_content links content items to it.
--     Campaigns themselves never change (M8).
--   * Token refresh: the worker takes accounts whose active authorisation
--     expires soon (accounts.next_token_refresh, leased), refreshes the token
--     at the platform and records the new authorisation
--     (accounts.complete_token_refresh), or the failure
--     (accounts.fail_token_refresh): after a refusal, or three failures in a
--     row, the account is marked as needing attention, with a reason code.
--     Tokens stay in the credential vault; the database holds references.
--   * The social inbox (accounts.inbox_items): replies and mentions addressed
--     to the tenant's own connected official accounts, as the platform's
--     official API reports them. The author is kept only as the public handle
--     the platform shows (flagged personal data), never profiled, and the
--     text and handle are removed when the item's retention ends. Items are
--     assigned to a member of the workspace and moved through a status.
--   * Corrections at the platforms: publishing.jobs gains correction_id, so
--     a corrected version published to the accounts of the earlier posts
--     carries the correction's public notice; the earlier posts are marked
--     for takedown where the platform allows it
--     (publishing.queue_correction_takedown).
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- the campaign planner
CREATE TABLE publishing.campaign_plans (
    campaign_id  uuid PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    -- [{"text": ..., "metric": "impressions|engagements|reach|followers", "target": n}]
    objectives   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(objectives) = 'array' AND jsonb_array_length(objectives) <= 20
                                                     AND length(objectives::text) <= 20000),
    -- [{"name": ..., "description": ...}]: groups described in words, never people.
    audiences    jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(audiences) = 'array' AND jsonb_array_length(audiences) <= 20
                                                    AND length(audiences::text) <= 20000),
    starts_on    date,
    ends_on      date,
    status       text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed', 'cancelled')),
    updated_by   uuid REFERENCES identity.users(id),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (campaign_id, tenant_id) REFERENCES publishing.campaigns(id, tenant_id),
    CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
    -- No identifiers of individuals in an audience (spec 09: no profiling for persuasion).
    CHECK (NOT jsonb_path_exists(audiences, 'strict $[*].keyvalue() ? (!(@.key == "name" || @.key == "description"))')),
    CHECK (NOT jsonb_path_exists(objectives, 'strict $[*].metric ? (!(@ == "impressions" || @ == "engagements" || @ == "reach" || @ == "followers"))'))
);

CREATE TABLE publishing.campaign_content (
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    campaign_id  uuid NOT NULL,
    asset_id     uuid NOT NULL,
    added_by     uuid REFERENCES identity.users(id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (campaign_id, asset_id),
    FOREIGN KEY (campaign_id, tenant_id) REFERENCES publishing.campaigns(id, tenant_id),
    FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id)
);

CREATE OR REPLACE FUNCTION publishing.check_campaign_plan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF current_user = 'thyron_worker' THEN
    RAISE EXCEPTION 'people plan campaigns' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
       ARRAY['publishing_operator', 'editorial_manager', 'client_admin', 'tenant_owner'])) THEN
    RAISE EXCEPTION 'your role cannot plan campaigns in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM publishing.campaigns c WHERE c.id = NEW.campaign_id AND c.workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'a plan belongs to its campaign''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'campaign_content' THEN
    IF NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.workspace_id = NEW.workspace_id) THEN
      RAISE EXCEPTION 'linked content is in the campaign''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    NEW.added_by := COALESCE(actor, NEW.added_by);
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.campaign_id <> OLD.campaign_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id
       OR NEW.created_at <> OLD.created_at) THEN
    RAISE EXCEPTION 'a plan stays with its campaign' USING ERRCODE = 'check_violation', HINT = 'publishing.immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'a % campaign plan is final', OLD.status USING ERRCODE = 'check_violation', HINT = 'publishing.plan_closed';
  END IF;
  NEW.updated_by := COALESCE(actor, NEW.updated_by);
  NEW.updated_at := now();
  IF TG_OP = 'INSERT' THEN NEW.created_at := now(); END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER campaign_plans_rules BEFORE INSERT OR UPDATE ON publishing.campaign_plans
  FOR EACH ROW EXECUTE FUNCTION publishing.check_campaign_plan();
CREATE TRIGGER campaign_content_rules BEFORE INSERT ON publishing.campaign_content
  FOR EACH ROW EXECUTE FUNCTION publishing.check_campaign_plan();
CREATE TRIGGER campaign_plans_no_delete BEFORE DELETE ON publishing.campaign_plans
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- scheduled token refresh
ALTER TABLE accounts.social_accounts
  ADD COLUMN needs_attention    boolean NOT NULL DEFAULT false,
  ADD COLUMN attention_reason   text CHECK (attention_reason IS NULL OR attention_reason ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  ADD COLUMN refresh_failures   smallint NOT NULL DEFAULT 0 CHECK (refresh_failures BETWEEN 0 AND 100),
  ADD COLUMN refresh_lease_until timestamptz,
  ADD COLUMN last_refresh_at    timestamptz,
  ADD COLUMN inbox_synced_at    timestamptz,
  ADD COLUMN inbox_lease_until  timestamptz;

-- People never write these: only the worker's functions below.
CREATE OR REPLACE FUNCTION accounts.refresh_columns_by_functions() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('thyron_app', 'thyron_worker') AND COALESCE(current_setting('thyron.token_refresh', true), '') = ''
     AND (NEW.needs_attention IS DISTINCT FROM OLD.needs_attention OR NEW.attention_reason IS DISTINCT FROM OLD.attention_reason
       OR NEW.refresh_failures IS DISTINCT FROM OLD.refresh_failures OR NEW.refresh_lease_until IS DISTINCT FROM OLD.refresh_lease_until
       OR NEW.last_refresh_at IS DISTINCT FROM OLD.last_refresh_at OR NEW.inbox_synced_at IS DISTINCT FROM OLD.inbox_synced_at
       OR NEW.inbox_lease_until IS DISTINCT FROM OLD.inbox_lease_until) THEN
    RAISE EXCEPTION 'token refresh and inbox state change only through the worker''s functions' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER social_accounts_refresh_state BEFORE UPDATE ON accounts.social_accounts
  FOR EACH ROW EXECUTE FUNCTION accounts.refresh_columns_by_functions();

-- A new authorisation (connect or refresh) clears the attention flag.
CREATE OR REPLACE FUNCTION accounts.clear_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM set_config('thyron.token_refresh', 'on', true);
  UPDATE accounts.social_accounts SET needs_attention = false, attention_reason = NULL, refresh_failures = 0
   WHERE id = NEW.account_id AND (needs_attention OR refresh_failures > 0);
  PERFORM set_config('thyron.token_refresh', '', true);
  RETURN NULL;
END
$$;
CREATE TRIGGER authorisations_clear_attention AFTER INSERT ON accounts.authorisations
  FOR EACH ROW EXECUTE FUNCTION accounts.clear_attention();

-- The next account whose token expires within p_window, leased for p_lease_seconds.
CREATE OR REPLACE FUNCTION accounts.next_token_refresh(p_window_seconds integer, p_lease_seconds integer DEFAULT 300)
RETURNS TABLE (account_id uuid, tenant_id uuid, workspace_id uuid, authorisation_id uuid, token_reference text, expires_at timestamptz,
               platform_code text, external_account_id text, refresh_failures smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record;
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') OR COALESCE(current_setting('app.tenant_id', true), '') <> '' THEN
    RAISE EXCEPTION 'only the worker, outside any tenant context, takes token refreshes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.id AS account_id, s.tenant_id, s.workspace_id, a.id AS authorisation_id, a.token_reference, a.expires_at, p.code AS platform_code,
         s.external_account_id, s.refresh_failures
    INTO r
    FROM accounts.social_accounts s
    JOIN accounts.authorisations a ON a.account_id = s.id AND a.status = 'active'
    JOIN global.platforms p ON p.id = s.platform_id
   WHERE s.connection_status = 'connected' AND NOT s.needs_attention
     AND a.expires_at IS NOT NULL AND a.expires_at <= now() + make_interval(secs => p_window_seconds)
     AND (s.refresh_lease_until IS NULL OR s.refresh_lease_until < now())
     -- A platform whose tokens live shorter than the window is not refreshed again at once: at most every quarter of the window.
     AND (s.last_refresh_at IS NULL OR s.last_refresh_at < now() - make_interval(secs => p_window_seconds / 4))
   ORDER BY a.expires_at
   FOR UPDATE OF s SKIP LOCKED LIMIT 1;
  IF r.account_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.tenant_id', r.tenant_id::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  PERFORM set_config('thyron.token_refresh', 'on', true);
  UPDATE accounts.social_accounts SET refresh_lease_until = now() + make_interval(secs => GREATEST(30, p_lease_seconds)) WHERE id = r.account_id;
  PERFORM set_config('thyron.token_refresh', '', true);
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.scope', '', true);
  RETURN QUERY SELECT r.account_id, r.tenant_id, r.workspace_id, r.authorisation_id, r.token_reference, r.expires_at, r.platform_code,
                      r.external_account_id, r.refresh_failures;
END
$$;
REVOKE ALL ON FUNCTION accounts.next_token_refresh(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.next_token_refresh(integer, integer) TO thyron_worker;

-- Records a refreshed token: the old authorisation expires and the new one, in the vault already, becomes active.
CREATE OR REPLACE FUNCTION accounts.complete_token_refresh(p_account uuid, p_old_authorisation uuid, p_token_reference text, p_scopes text[],
                                                           p_expires_at timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE acc record; nid uuid; prev_tenant text := current_setting('app.tenant_id', true); prev_scope text := current_setting('app.scope', true);
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the worker records a scheduled refresh' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.id, s.tenant_id, s.workspace_id INTO acc FROM accounts.social_accounts s WHERE s.id = p_account;
  IF acc.id IS NULL OR COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), acc.tenant_id::text) <> acc.tenant_id::text THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('app.tenant_id', acc.tenant_id::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  IF NOT EXISTS (SELECT 1 FROM accounts.authorisations a WHERE a.id = p_old_authorisation AND a.account_id = p_account AND a.status = 'active') THEN
    RAISE EXCEPTION 'the authorisation was replaced or revoked meanwhile' USING ERRCODE = 'check_violation', HINT = 'accounts.authorisation_changed';
  END IF;
  UPDATE accounts.authorisations SET status = 'expired' WHERE id = p_old_authorisation;
  INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes, expires_at)
  VALUES (acc.tenant_id, acc.workspace_id, acc.id, p_token_reference, p_scopes, p_expires_at) RETURNING id INTO nid;
  PERFORM set_config('thyron.token_refresh', 'on', true);
  UPDATE accounts.social_accounts SET connection_status = 'connected', permission_scope = p_scopes, refresh_lease_until = NULL,
         last_refresh_at = now(), refresh_failures = 0, needs_attention = false, attention_reason = NULL
   WHERE id = acc.id;
  PERFORM set_config('thyron.token_refresh', '', true);
  -- The caller's context, as it was (the worker records its events in it).
  PERFORM set_config('app.tenant_id', COALESCE(prev_tenant, ''), true);
  PERFORM set_config('app.scope', COALESCE(prev_scope, ''), true);
  RETURN nid;
END
$$;
REVOKE ALL ON FUNCTION accounts.complete_token_refresh(uuid, uuid, text, text[], timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.complete_token_refresh(uuid, uuid, text, text[], timestamptz) TO thyron_worker;

-- Records a failed refresh (a reason code, never a token). A refusal by the
-- platform, or the third failure in a row, marks the account as needing attention.
CREATE OR REPLACE FUNCTION accounts.fail_token_refresh(p_account uuid, p_reason text, p_permanent boolean, p_retry_seconds integer DEFAULT 900)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n smallint; attention boolean; owner_tenant uuid; prev_tenant text := current_setting('app.tenant_id', true); prev_scope text := current_setting('app.scope', true);
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the worker records a scheduled refresh' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reason !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' THEN
    RAISE EXCEPTION 'the reason is a code' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.tenant_id INTO owner_tenant FROM accounts.social_accounts s WHERE s.id = p_account;
  IF owner_tenant IS NULL OR COALESCE(NULLIF(prev_tenant, ''), owner_tenant::text) <> owner_tenant::text THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('app.tenant_id', owner_tenant::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  PERFORM set_config('thyron.token_refresh', 'on', true);
  UPDATE accounts.social_accounts SET refresh_failures = LEAST(refresh_failures + 1, 100), last_refresh_at = now(),
         refresh_lease_until = now() + make_interval(secs => GREATEST(60, p_retry_seconds)),
         needs_attention = needs_attention OR p_permanent OR refresh_failures + 1 >= 3,
         attention_reason = CASE WHEN needs_attention OR p_permanent OR refresh_failures + 1 >= 3 THEN p_reason ELSE attention_reason END
   WHERE id = p_account RETURNING refresh_failures, needs_attention INTO n, attention;
  PERFORM set_config('thyron.token_refresh', '', true);
  -- The caller's context, as it was (the worker records its events in it).
  PERFORM set_config('app.tenant_id', COALESCE(prev_tenant, ''), true);
  PERFORM set_config('app.scope', COALESCE(prev_scope, ''), true);
  RETURN COALESCE(attention, false);
END
$$;
REVOKE ALL ON FUNCTION accounts.fail_token_refresh(uuid, text, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.fail_token_refresh(uuid, text, boolean, integer) TO thyron_worker;

-- For the refresh alert (THY-MON-55): every tenant, counts only.
CREATE OR REPLACE FUNCTION accounts.token_refresh_stats(OUT needing_attention bigint, OUT expiring_unrefreshed bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT (SELECT count(*) FROM accounts.social_accounts s WHERE s.needs_attention AND s.connection_status = 'connected'),
         (SELECT count(*) FROM accounts.authorisations a JOIN accounts.social_accounts s ON s.id = a.account_id
           WHERE a.status = 'active' AND a.expires_at IS NOT NULL AND a.expires_at < now() + interval '1 hour' AND s.connection_status = 'connected')
$$;
REVOKE ALL ON FUNCTION accounts.token_refresh_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.token_refresh_stats() TO thyron_worker;

-- ---------------------------------------------------------------- the social inbox
CREATE TABLE accounts.inbox_items (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL,
    workspace_id           uuid NOT NULL,
    account_id             uuid NOT NULL,
    platform_item_id       text NOT NULL CHECK (length(platform_item_id) BETWEEN 1 AND 300),
    kind                   text NOT NULL CHECK (kind IN ('reply', 'mention', 'comment')),
    text                   text CHECK (text IS NULL OR length(text) <= 5000),
    -- The public handle the platform shows; personal data, removed at the end of retention.
    author_handle          text CHECK (author_handle IS NULL OR length(author_handle) <= 200),
    contains_personal_data boolean NOT NULL DEFAULT true,
    in_reply_to_post_id    text CHECK (in_reply_to_post_id IS NULL OR length(in_reply_to_post_id) <= 300),
    receipt_id             uuid REFERENCES publishing.receipts(id),
    received_at            timestamptz NOT NULL,
    status                 text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed')),
    assigned_to            uuid REFERENCES identity.users(id),
    status_note            text CHECK (status_note IS NULL OR length(status_note) <= 2000),
    reply_asset_id         uuid,
    retention_until        timestamptz NOT NULL,
    anonymised_at          timestamptz,
    changed_by             uuid REFERENCES identity.users(id),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, platform_item_id),
    FOREIGN KEY (account_id, tenant_id) REFERENCES accounts.social_accounts(id, tenant_id),
    FOREIGN KEY (reply_asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
    CHECK (status NOT IN ('assigned', 'in_progress') OR assigned_to IS NOT NULL),
    CHECK (retention_until > received_at)
);
CREATE INDEX inbox_queue ON accounts.inbox_items (tenant_id, workspace_id, status, received_at DESC);
CREATE INDEX inbox_retention ON accounts.inbox_items (retention_until) WHERE anonymised_at IS NULL;

CREATE OR REPLACE FUNCTION accounts.check_inbox_item() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      RAISE EXCEPTION 'inbox items come from the platform, through the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounts.social_accounts s WHERE s.id = NEW.account_id AND s.workspace_id = NEW.workspace_id
                     AND s.ownership_status = 'verified') THEN
      RAISE EXCEPTION 'the inbox holds only items addressed to the workspace''s own verified accounts' USING ERRCODE = 'check_violation';
    END IF;
    NEW.status := 'new'; NEW.assigned_to := NULL; NEW.status_note := NULL; NEW.reply_asset_id := NULL; NEW.changed_by := NULL;
    NEW.anonymised_at := NULL;
    NEW.created_at := now(); NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.account_id <> OLD.account_id
     OR NEW.platform_item_id <> OLD.platform_item_id OR NEW.kind <> OLD.kind OR NEW.received_at <> OLD.received_at
     OR NEW.in_reply_to_post_id IS DISTINCT FROM OLD.in_reply_to_post_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'what the platform reported never changes' USING ERRCODE = 'check_violation', HINT = 'accounts.immutable';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF NEW.text IS DISTINCT FROM OLD.text OR NEW.author_handle IS DISTINCT FROM OLD.author_handle OR NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
       OR NEW.retention_until <> OLD.retention_until OR NEW.anonymised_at IS DISTINCT FROM OLD.anonymised_at
       OR NEW.contains_personal_data <> OLD.contains_personal_data THEN
      RAISE EXCEPTION 'people change only an item''s handling' USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
    END IF;
    IF actor IS NULL OR NOT identity.actor_holds_role(OLD.tenant_id, OLD.workspace_id,
         ARRAY['publishing_operator', 'editorial_manager', 'content_creator', 'client_admin', 'tenant_owner']) THEN
      RAISE EXCEPTION 'your role cannot handle the inbox of this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'accounts.not_permitted';
    END IF;
    IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM identity.memberships m WHERE m.user_id = NEW.assigned_to AND m.tenant_id = OLD.tenant_id AND m.status = 'active'
            AND (m.workspace_id = OLD.workspace_id OR m.workspace_id IS NULL)) THEN
      RAISE EXCEPTION 'an item is assigned to a member of the workspace' USING ERRCODE = 'check_violation', HINT = 'accounts.assignee_not_member';
    END IF;
    IF NEW.reply_asset_id IS DISTINCT FROM OLD.reply_asset_id AND NEW.reply_asset_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.reply_asset_id AND a.workspace_id = OLD.workspace_id) THEN
      RAISE EXCEPTION 'a reply is a content item of the same workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status IN ('closed', 'dismissed') AND NEW.status <> OLD.status AND NEW.status <> 'new' THEN
      RAISE EXCEPTION 'a % item is reopened as new first', OLD.status USING ERRCODE = 'check_violation', HINT = 'accounts.inbox_transition';
    END IF;
    IF NEW.status = 'dismissed' AND OLD.status <> 'dismissed' AND (NEW.status_note IS NULL OR length(btrim(NEW.status_note)) < 5) THEN
      RAISE EXCEPTION 'dismissing an item says why' USING ERRCODE = 'check_violation', HINT = 'accounts.reason_required';
    END IF;
    NEW.changed_by := actor;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER inbox_items_rules BEFORE INSERT OR UPDATE ON accounts.inbox_items
  FOR EACH ROW EXECUTE FUNCTION accounts.check_inbox_item();
CREATE TRIGGER inbox_items_no_delete BEFORE DELETE ON accounts.inbox_items
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The next connected account to read the inbox of (the worker decides whether its platform offers it).
CREATE OR REPLACE FUNCTION accounts.next_inbox_sync(p_interval_seconds integer, p_lease_seconds integer DEFAULT 300)
RETURNS TABLE (account_id uuid, tenant_id uuid, workspace_id uuid, token_reference text, platform_code text, external_account_id text, synced_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE r record;
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') OR COALESCE(current_setting('app.tenant_id', true), '') <> '' THEN
    RAISE EXCEPTION 'only the worker, outside any tenant context, reads inboxes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.id AS account_id, s.tenant_id, s.workspace_id, a.token_reference, p.code AS platform_code, s.external_account_id, s.inbox_synced_at
    INTO r
    FROM accounts.social_accounts s
    JOIN accounts.authorisations a ON a.account_id = s.id AND a.status = 'active'
    JOIN global.platforms p ON p.id = s.platform_id
   WHERE s.connection_status = 'connected' AND s.ownership_status = 'verified'
     AND (s.inbox_synced_at IS NULL OR s.inbox_synced_at < now() - make_interval(secs => p_interval_seconds))
     AND (s.inbox_lease_until IS NULL OR s.inbox_lease_until < now())
   ORDER BY s.inbox_synced_at NULLS FIRST
   FOR UPDATE OF s SKIP LOCKED LIMIT 1;
  IF r.account_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.tenant_id', r.tenant_id::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  PERFORM set_config('thyron.token_refresh', 'on', true);
  UPDATE accounts.social_accounts SET inbox_lease_until = now() + make_interval(secs => GREATEST(30, p_lease_seconds)) WHERE id = r.account_id;
  PERFORM set_config('thyron.token_refresh', '', true);
  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.scope', '', true);
  RETURN QUERY SELECT r.account_id, r.tenant_id, r.workspace_id, r.token_reference, r.platform_code, r.external_account_id, r.inbox_synced_at;
END
$$;
REVOKE ALL ON FUNCTION accounts.next_inbox_sync(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.next_inbox_sync(integer, integer) TO thyron_worker;

CREATE OR REPLACE FUNCTION accounts.finish_inbox_sync(p_account uuid, p_synced_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE owner_tenant uuid; prev_tenant text := current_setting('app.tenant_id', true); prev_scope text := current_setting('app.scope', true);
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the worker reads inboxes' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.tenant_id INTO owner_tenant FROM accounts.social_accounts s WHERE s.id = p_account;
  IF owner_tenant IS NULL OR COALESCE(NULLIF(prev_tenant, ''), owner_tenant::text) <> owner_tenant::text THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('app.tenant_id', owner_tenant::text, true);
  PERFORM set_config('app.scope', 'tenant', true);
  PERFORM set_config('thyron.token_refresh', 'on', true);
  -- A read that failed (or a platform without an inbox) is tried again in 15 minutes, not at once.
  UPDATE accounts.social_accounts SET inbox_synced_at = COALESCE(p_synced_at, inbox_synced_at),
         inbox_lease_until = CASE WHEN p_synced_at IS NULL THEN now() + interval '15 minutes' END WHERE id = p_account;
  PERFORM set_config('thyron.token_refresh', '', true);
  -- The caller's context, as it was (the worker records its events in it).
  PERFORM set_config('app.tenant_id', COALESCE(prev_tenant, ''), true);
  PERFORM set_config('app.scope', COALESCE(prev_scope, ''), true);
END
$$;
REVOKE ALL ON FUNCTION accounts.finish_inbox_sync(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.finish_inbox_sync(uuid, timestamptz) TO thyron_worker;

-- Minimisation: at the end of retention the text and the handle go; the handling record stays.
CREATE OR REPLACE FUNCTION accounts.anonymise_inbox(p_batch integer DEFAULT 500) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF NOT pg_has_role(session_user, 'thyron_worker', 'MEMBER') THEN
    RAISE EXCEPTION 'only the worker applies retention' USING ERRCODE = 'insufficient_privilege';
  END IF;
  WITH due AS (SELECT id FROM accounts.inbox_items WHERE retention_until <= now() AND anonymised_at IS NULL ORDER BY retention_until LIMIT p_batch)
  UPDATE accounts.inbox_items i SET text = NULL, author_handle = NULL, contains_personal_data = false, anonymised_at = now()
    FROM due WHERE i.id = due.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION accounts.anonymise_inbox(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.anonymise_inbox(integer) TO thyron_worker;

-- ---------------------------------------------------------------- corrections at the platforms
ALTER TABLE editorial.corrections ADD CONSTRAINT corrections_id_tenant UNIQUE (id, tenant_id);
ALTER TABLE publishing.jobs ADD COLUMN correction_id uuid,
  ADD CONSTRAINT jobs_correction_fk FOREIGN KEY (correction_id, tenant_id) REFERENCES editorial.corrections(id, tenant_id);

CREATE OR REPLACE FUNCTION publishing.check_job_correction() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.correction_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM editorial.corrections c JOIN content.versions v ON v.asset_id = c.asset_id
        WHERE c.id = NEW.correction_id AND c.status = 'closed' AND v.id = NEW.version_id) THEN
    RAISE EXCEPTION 'a correction is published with a version of its item once the correction is approved'
      USING ERRCODE = 'check_violation', HINT = 'editorial.correction_not_closed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER jobs_correction BEFORE INSERT ON publishing.jobs
  FOR EACH ROW EXECUTE FUNCTION publishing.check_job_correction();

-- Marks an earlier post of a corrected item for takedown, where the platform allows it (the worker does it).
CREATE OR REPLACE FUNCTION publishing.queue_correction_takedown(p_correction uuid, p_receipt uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c record; r record;
BEGIN
  SELECT x.id, x.asset_id, x.status, x.tenant_id, x.workspace_id, x.closed_approval_id INTO c FROM editorial.corrections x
   WHERE x.id = p_correction AND x.tenant_id = security.current_tenant_id()
     AND (security.tenant_scope() OR x.workspace_id = security.current_workspace_id());
  IF c.id IS NULL THEN
    RAISE EXCEPTION 'no such correction' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT identity.actor_has_permission(c.tenant_id, c.workspace_id, 'publishing.create') THEN
    RAISE EXCEPTION 'only a person holding publishing.create takes posts down' USING ERRCODE = 'insufficient_privilege', HINT = 'publishing.not_permitted';
  END IF;
  IF c.status <> 'closed' THEN
    RAISE EXCEPTION 'the correction is approved first' USING ERRCODE = 'check_violation', HINT = 'editorial.correction_not_closed';
  END IF;
  SELECT p.id, p.job_id, p.takedown_status INTO r FROM publishing.receipts p JOIN publishing.jobs j ON j.id = p.job_id
    JOIN content.versions v ON v.id = j.version_id JOIN editorial.approvals a ON a.id = c.closed_approval_id
   WHERE p.id = p_receipt AND v.asset_id = c.asset_id AND j.version_id <> a.version_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'the post is not an earlier post of the corrected item' USING ERRCODE = 'check_violation';
  END IF;
  IF r.takedown_status <> 'none' THEN
    RETURN r.takedown_status;
  END IF;
  PERFORM set_config('thyron.publishing_job', r.job_id::text, true);
  UPDATE publishing.receipts SET takedown_status = 'pending' WHERE id = r.id;
  PERFORM set_config('thyron.publishing_job', '', true);
  RETURN 'pending';
END
$$;
REVOKE ALL ON FUNCTION publishing.queue_correction_takedown(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.queue_correction_takedown(uuid, uuid) TO thyron_app;

-- ---------------------------------------------------------------- isolation and privileges
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['publishing.campaign_plans', 'publishing.campaign_content', 'accounts.inbox_items'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', t);
  END LOOP;
END
$$;
-- The worker's functions read across tenants outside any tenant context (as 0019/0020 do for publishing).
CREATE POLICY queue_read ON accounts.authorisations FOR SELECT TO thyron_owner USING (security.worker_session());
CREATE POLICY queue_lock ON accounts.social_accounts FOR UPDATE TO thyron_owner USING (security.worker_session()) WITH CHECK (false);
CREATE POLICY queue_retention ON accounts.inbox_items FOR ALL TO thyron_owner USING (security.worker_session()) WITH CHECK (security.worker_session());
GRANT INSERT (campaign_id, tenant_id, workspace_id, objectives, audiences, starts_on, ends_on, status),
      UPDATE (objectives, audiences, starts_on, ends_on, status) ON publishing.campaign_plans TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, campaign_id, asset_id) ON publishing.campaign_content TO thyron_app;
GRANT INSERT (id, tenant_id, workspace_id, account_id, platform_item_id, kind, text, author_handle, in_reply_to_post_id, receipt_id, received_at, retention_until)
  ON accounts.inbox_items TO thyron_worker;
GRANT UPDATE (status, assigned_to, status_note, reply_asset_id) ON accounts.inbox_items TO thyron_app;
GRANT INSERT (correction_id) ON publishing.jobs TO thyron_app;

RESET ROLE;
