-- THYRON database migration 0046: evidence viewing, forensic web capture,
-- redaction, licensed feeds and exports to customers' systems (milestone M21,
-- workstream B; review items 137–139, 148, 149; specification 19 §6, §10).
--
--   * Evidence items record the media type the server detected from the
--     bytes (never the uploader's word); the viewer serves only safe types.
--   * Redaction makes a new, derived evidence item: the original is never
--     altered (evidence items stay immutable). The derived item names its
--     original and what was redacted, its registration says so in the hashed
--     custody chain, and the original gets a `redacted` custody event with
--     its own, unchanged hash.
--   * Forensic web capture of public pages (WARC and a screenshot), OFF by
--     default. A capture is queued only where all of these hold:
--       - the tenant's national environment has an approved, in-force legal
--         pack rule allowing it: a jurisdiction profile of type `evidence`
--         whose rules hold {"forensic_web_capture": {"permitted": true}}
--         (an owner decision per country, D-43; none exists by default);
--       - the workspace holds the `evidence` module;
--       - the page's host is covered by an approved public source of the
--         tenant's environment whose terms permit automated collection (the
--         M17 registry, migration 0034), so each source's terms apply;
--       - the requester is an evidence custodian contributing to the open case.
--     Captures run in the capture worker only (claim and completion are
--     worker-session functions); the API process only queues them. The gate
--     is checked again when the worker claims a capture.
--   * Licences of licensed and partner feeds: collection from such a source
--     needs an active licence recorded for it, and ends when the licence is
--     revoked or expires; each collection run records the licence it ran under.
--   * Exports to customers' own systems (SIEM, case systems) through signed
--     webhooks: endpoints kept by the workspace's administrators, holding a
--     vault reference to their signing secret, and a delivery queue.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- evidence: media type and derivation
ALTER TABLE intelligence.evidence_items
  ADD COLUMN media_type        text CHECK (media_type ~ '^[a-z]+/[a-z0-9.+-]{1,100}$'),
  ADD COLUMN derived_from      uuid,
  ADD COLUMN derivation        text CHECK (derivation IN ('redaction')),
  ADD COLUMN derivation_detail jsonb CHECK (derivation_detail IS NULL OR (jsonb_typeof(derivation_detail) = 'object' AND pg_column_size(derivation_detail) <= 65536)),
  ADD COLUMN capture_id        uuid,
  ADD CONSTRAINT evidence_derived_fk FOREIGN KEY (derived_from, tenant_id) REFERENCES intelligence.evidence_items(id, tenant_id),
  ADD CONSTRAINT evidence_derivation CHECK ((derived_from IS NULL) = (derivation IS NULL) AND (derivation IS NULL OR derivation_detail IS NOT NULL));

ALTER TABLE intelligence.custody_events DROP CONSTRAINT custody_events_action_check;
ALTER TABLE intelligence.custody_events ADD CONSTRAINT custody_events_action_check CHECK (action IN (
  'acquired', 'registered', 'accessed', 'copied', 'transferred', 'analysed', 'exported', 'sealed', 'returned', 'disposed', 'redacted'));

-- A derived item: a redaction of an item of the same case, never of a disposed one, never identical to it.
CREATE OR REPLACE FUNCTION intelligence.check_evidence_derivation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  IF NEW.capture_id IS NOT NULL AND current_user IN ('thyron_app', 'thyron_worker') THEN
    RAISE EXCEPTION 'captured evidence is registered by the capture worker only' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF NEW.derived_from IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO o FROM intelligence.evidence_items WHERE id = NEW.derived_from;
  IF o.id IS NULL OR o.case_id <> NEW.case_id THEN
    RAISE EXCEPTION 'a redacted copy is derived from an item of the same case' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
  END IF;
  IF o.sha256 = NEW.sha256 THEN
    RAISE EXCEPTION 'a redacted copy differs from its original' USING ERRCODE = 'check_violation', HINT = 'intelligence.redaction_unchanged';
  END IF;
  IF EXISTS (SELECT 1 FROM intelligence.custody_events x WHERE x.evidence_id = o.id AND x.action = 'disposed') THEN
    RAISE EXCEPTION 'a disposed item is not redacted' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_disposed';
  END IF;
  IF current_user = 'thyron_app' AND NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'custody.write') THEN
    RAISE EXCEPTION 'only the evidence custodian redacts' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER evidence_items_derivation BEFORE INSERT ON intelligence.evidence_items
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_evidence_derivation();

-- Registration names the object version, and for a derived or captured item what it came from (in the hashed custody chain).
CREATE OR REPLACE FUNCTION intelligence.record_registration() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE o_number text; o_sha text;
BEGIN
  PERFORM set_config('thyron.evidence_registration', NEW.id::text, true);
  IF NEW.derived_from IS NOT NULL THEN SELECT evidence_number, sha256 INTO o_number, o_sha FROM intelligence.evidence_items WHERE id = NEW.derived_from; END IF;
  INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, 'registered', COALESCE(NEW.registered_by, NEW.acquired_by), NEW.sha256,
          left('Registered as ' || NEW.evidence_number || ' (' || NEW.acquisition_method || ')'
            || CASE WHEN NEW.storage_version_id IS NOT NULL THEN '; object version ' || NEW.storage_version_id ELSE '' END
            || CASE WHEN NEW.derived_from IS NOT NULL THEN '; redacted copy of ' || o_number || ' (SHA-256 ' || o_sha || ')' ELSE '' END
            || CASE WHEN NEW.capture_id IS NOT NULL THEN '; forensic web capture ' || NEW.capture_id ELSE '' END, 2000), 0, '', '');
  -- The original keeps its hash: the redaction is recorded on it too.
  IF NEW.derived_from IS NOT NULL THEN
    PERFORM set_config('thyron.evidence_redaction', NEW.derived_from::text, true);
    INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
    VALUES (NEW.tenant_id, NEW.workspace_id, NEW.derived_from, 'redacted', COALESCE(NEW.registered_by, NEW.acquired_by), o_sha,
            left('Redacted copy ' || NEW.evidence_number || ' (SHA-256 ' || NEW.sha256 || ') derived; this item is unchanged', 2000), 0, '', '');
    PERFORM set_config('thyron.evidence_redaction', '', true);
  END IF;
  PERFORM set_config('thyron.evidence_registration', '', true);
  RETURN NULL;
END
$$;

-- Custody (0021), with `redacted`: recorded only by the registration of a
-- redacted copy (never by hand), and allowed on a sealed item, which it does
-- not change.
CREATE OR REPLACE FUNCTION intelligence.check_custody() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; e record; last_action text; sealed boolean;
BEGIN
  SELECT * INTO e FROM intelligence.evidence_items WHERE id = NEW.evidence_id;
  IF e.id IS NULL THEN RAISE EXCEPTION 'no such evidence item' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid'; END IF;
  NEW.tenant_id := e.tenant_id; NEW.workspace_id := e.workspace_id;
  IF COALESCE(current_setting('thyron.evidence_registration', true), '') = NEW.evidence_id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.action = 'registered' THEN
    RAISE EXCEPTION 'registration is recorded when the item is registered' USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_invalid';
  END IF;
  IF NEW.action = 'redacted' AND COALESCE(current_setting('thyron.evidence_redaction', true), '') <> NEW.evidence_id::text THEN
    RAISE EXCEPTION 'a redaction is recorded when its copy is registered' USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_invalid';
  END IF;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT security.case_access_at_least(e.case_id, CASE WHEN NEW.action IN ('accessed', 'analysed') THEN 'read' ELSE 'contribute' END)
       OR (NEW.action NOT IN ('accessed', 'analysed') AND NOT identity.actor_has_permission(e.tenant_id, e.workspace_id, 'custody.write')) THEN
      RAISE EXCEPTION 'only the evidence custodian records this custody action' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.actor_id := actor;
  END IF;
  SELECT action INTO last_action FROM intelligence.custody_events WHERE evidence_id = NEW.evidence_id ORDER BY seq DESC LIMIT 1;
  sealed := EXISTS (SELECT 1 FROM intelligence.custody_events WHERE evidence_id = NEW.evidence_id AND action = 'sealed');
  IF last_action = 'disposed' THEN
    RAISE EXCEPTION 'a disposed item has no further custody' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_disposed';
  END IF;
  IF sealed AND NEW.action NOT IN ('accessed', 'exported', 'returned', 'disposed', 'redacted') THEN
    RAISE EXCEPTION 'a sealed item is only accessed, exported, returned or disposed' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_sealed';
  END IF;
  IF NEW.action = 'transferred' AND (NEW.to_custodian IS NULL OR NOT EXISTS (
       SELECT 1 FROM identity.memberships m WHERE m.tenant_id = e.tenant_id AND m.user_id = NEW.to_custodian AND m.status = 'active'
          AND (m.workspace_id IS NULL OR m.workspace_id = e.workspace_id))) THEN
    RAISE EXCEPTION 'a transfer names a receiving custodian of the workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.custody_invalid';
  END IF;
  IF NEW.action = 'disposed' AND EXISTS (SELECT 1 FROM compliance.legal_holds h WHERE h.tenant_id = e.tenant_id AND h.released_at IS NULL
       AND (h.scope->'evidence_ids' ? e.id::text OR h.scope->>'case_id' = e.case_id::text OR h.scope->>'workspace_id' = e.workspace_id::text)) THEN
    RAISE EXCEPTION 'the item is under a legal hold' USING ERRCODE = 'check_violation', HINT = 'intelligence.legal_hold';
  END IF;
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- forensic web capture: the legal pack's rule
-- The rule of the tenant's national environment, from the approved, in-force
-- `evidence` profile of a jurisdiction of that environment, or NULL. Only
-- {"permitted": true} allows capture; no rule (the default) refuses it.
CREATE OR REPLACE FUNCTION intelligence.web_capture_rule(p_tenant uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p.rules -> 'forensic_web_capture'
    FROM organisation.tenants t
    JOIN national.jurisdictions j ON j.environment_id = t.national_environment_id
    JOIN national.jurisdiction_profiles p ON p.jurisdiction_id = j.id
   WHERE t.id = p_tenant AND p.profile_type = 'evidence' AND p.review_status = 'approved'
     AND p.effective_from <= current_date AND (p.effective_until IS NULL OR p.effective_until >= current_date)
     AND jsonb_typeof(p.rules -> 'forensic_web_capture') = 'object'
   ORDER BY (j.level = 'national') DESC, p.version DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION intelligence.web_capture_rule(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.web_capture_rule(uuid) TO thyron_app, thyron_worker, thyron_owner;

CREATE OR REPLACE FUNCTION intelligence.web_capture_permitted(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((intelligence.web_capture_rule(p_tenant) ->> 'permitted') = 'true', false)
$$;
GRANT EXECUTE ON FUNCTION intelligence.web_capture_permitted(uuid) TO thyron_app, thyron_worker, thyron_owner;

-- The approved public source of the tenant's environment that covers a URL's host and permits automated collection, or NULL.
CREATE OR REPLACE FUNCTION intelligence.capture_source_for(p_tenant uuid, p_url text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p.id FROM organisation.tenants t JOIN national.public_sources p ON p.environment_id = t.national_environment_id
   WHERE t.id = p_tenant AND p.status = 'approved' AND p.terms_permit_automated
     AND lower(substring(p_url FROM '^https?://([a-z0-9.-]+)(?::[0-9]+)?(?:/|$)')) = ANY (p.allowed_hosts)
   ORDER BY p.approved_at DESC NULLS LAST, p.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION intelligence.capture_source_for(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.capture_source_for(uuid, text) TO thyron_app, thyron_worker, thyron_owner;

CREATE TABLE intelligence.web_captures (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL,
    workspace_id        uuid NOT NULL,
    case_id             uuid NOT NULL,
    url                 text NOT NULL CHECK (url ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$' AND length(url) <= 2000),
    reason              text NOT NULL CHECK (length(reason) BETWEEN 5 AND 2000),
    public_source_id    uuid NOT NULL REFERENCES national.public_sources(id),
    legal_rule          jsonb NOT NULL CHECK (jsonb_typeof(legal_rule) = 'object'),
    requested_by        uuid NOT NULL REFERENCES identity.users(id),
    status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'capturing', 'captured', 'refused', 'failed')),
    attempts            integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
    claimed_at          timestamptz,
    reason_code         text CHECK (reason_code ~ '^[a-z][a-z_]{2,40}$'),
    detail              text CHECK (length(detail) <= 500),
    http_status         smallint CHECK (http_status BETWEEN 100 AND 599),
    final_url           text CHECK (length(final_url) <= 2000),
    captured_at         timestamptz,
    warc_evidence_id    uuid,
    screenshot_evidence_id uuid,
    created_at          timestamptz NOT NULL DEFAULT now(),
    finished_at         timestamptz,
    UNIQUE (id, tenant_id),
    CHECK ((status IN ('refused', 'failed')) = (reason_code IS NOT NULL)),
    CHECK ((status = 'captured') = (warc_evidence_id IS NOT NULL AND captured_at IS NOT NULL)),
    FOREIGN KEY (case_id, tenant_id) REFERENCES intelligence.cases(id, tenant_id),
    FOREIGN KEY (warc_evidence_id, tenant_id) REFERENCES intelligence.evidence_items(id, tenant_id),
    FOREIGN KEY (screenshot_evidence_id, tenant_id) REFERENCES intelligence.evidence_items(id, tenant_id)
);
CREATE INDEX web_captures_queue ON intelligence.web_captures (created_at) WHERE status IN ('queued', 'capturing');
-- evidence_items.capture_id has no foreign key (the capture refers to its evidence, and deletion orders
-- tables by their references); only the capture worker's function sets it (check_evidence_derivation).

CREATE OR REPLACE FUNCTION intelligence.check_web_capture() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c record; rule jsonb; src uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'captures are kept with the case' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Progress is written only by the capture worker's functions.
    IF current_user IN ('thyron_app', 'thyron_worker') THEN
      RAISE EXCEPTION 'only the capture worker records a capture''s progress' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.case_id, NEW.url, NEW.reason, NEW.requested_by, NEW.created_at, NEW.public_source_id, NEW.legal_rule)
       IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.case_id, OLD.url, OLD.reason, OLD.requested_by, OLD.created_at, OLD.public_source_id, OLD.legal_rule) THEN
      RAISE EXCEPTION 'a capture request never changes' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
    END IF;
    IF OLD.status IN ('captured', 'refused', 'failed') THEN
      RAISE EXCEPTION 'a finished capture is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.capture_final';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO c FROM intelligence.cases WHERE id = NEW.case_id;
  IF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_has_permission(NEW.tenant_id, NEW.workspace_id, 'evidence.register')
       OR NOT security.case_access_at_least(NEW.case_id, 'contribute') THEN
      RAISE EXCEPTION 'only an evidence custodian who contributes to the case requests a capture'
        USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
    NEW.requested_by := actor;
  END IF;
  IF c.id IS NULL OR c.workspace_id <> NEW.workspace_id OR c.status <> 'open' THEN
    RAISE EXCEPTION 'captures are requested for an open case of their workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.case_not_open';
  END IF;
  IF NOT security.module_enabled_in('evidence', NEW.workspace_id) THEN
    RAISE EXCEPTION 'the evidence module is not licensed for this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
  END IF;
  rule := intelligence.web_capture_rule(NEW.tenant_id);
  IF rule IS NULL OR (rule ->> 'permitted') IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the legal pack of this country does not allow forensic web capture'
      USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.web_capture_not_permitted';
  END IF;
  src := intelligence.capture_source_for(NEW.tenant_id, NEW.url);
  IF src IS NULL THEN
    RAISE EXCEPTION 'the page''s host is not an approved public source whose terms permit automated collection'
      USING ERRCODE = 'check_violation', HINT = 'intelligence.capture_source_not_approved';
  END IF;
  NEW.public_source_id := src; NEW.legal_rule := rule;
  NEW.status := 'queued'; NEW.attempts := 0; NEW.claimed_at := NULL; NEW.reason_code := NULL; NEW.detail := NULL; NEW.http_status := NULL;
  NEW.final_url := NULL; NEW.captured_at := NULL; NEW.warc_evidence_id := NULL; NEW.screenshot_evidence_id := NULL; NEW.finished_at := NULL;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER web_captures_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.web_captures
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_web_capture();

ALTER TABLE intelligence.web_captures ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.web_captures FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.web_captures AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY case_need_to_know ON intelligence.web_captures AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id));
-- The capture worker's queue, across tenants, in a worker session only.
CREATE POLICY capture_queue ON intelligence.web_captures FOR ALL TO thyron_owner
  USING (security.worker_session() AND COALESCE(current_setting('thyron.capture_queue', true), '') = 'on')
  WITH CHECK (security.worker_session() AND COALESCE(current_setting('thyron.capture_queue', true), '') = 'on');
REVOKE ALL ON intelligence.web_captures FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON intelligence.web_captures TO thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by) ON intelligence.web_captures TO thyron_app;

-- The worker claims queued captures (and captures whose worker stopped
-- more than 30 minutes ago, at most three attempts). The gate is checked
-- again: a capture no longer allowed is refused, not run.
CREATE OR REPLACE FUNCTION intelligence.claim_web_captures(p_limit integer)
RETURNS TABLE (capture_id uuid, tenant_id uuid, workspace_id uuid, case_id uuid, url text, allowed_hosts text[], max_bytes integer,
               max_requests_per_hour integer, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE r record;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'captures are claimed in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.capture_queue', 'on', true);
  FOR r IN SELECT w.id, w.tenant_id, w.workspace_id, w.case_id, w.url, w.attempts FROM intelligence.web_captures w
            WHERE (w.status = 'queued' OR (w.status = 'capturing' AND w.claimed_at < now() - interval '30 minutes'))
            ORDER BY w.created_at, w.id LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE SKIP LOCKED LOOP
    -- The gate is checked in the capture's own tenant context.
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true), set_config('app.scope', 'tenant', true), set_config('app.workspace_id', '', true);
    IF r.attempts >= 3 THEN
      UPDATE intelligence.web_captures SET status = 'failed', reason_code = 'worker_stopped', detail = 'the capture worker stopped three times', finished_at = now()
       WHERE id = r.id;
    ELSIF NOT intelligence.web_capture_permitted(r.tenant_id) OR NOT security.module_enabled_in('evidence', r.workspace_id)
       OR intelligence.capture_source_for(r.tenant_id, r.url) IS NULL THEN
      UPDATE intelligence.web_captures SET status = 'refused', reason_code = 'no_longer_permitted',
             detail = 'the legal pack, the module or the source no longer allows this capture', finished_at = now() WHERE id = r.id;
    ELSE
      UPDATE intelligence.web_captures SET status = 'capturing', claimed_at = now(), attempts = attempts + 1 WHERE id = r.id;
      RETURN QUERY SELECT r.id, r.tenant_id, r.workspace_id, r.case_id, r.url, p.allowed_hosts, p.max_bytes, p.max_requests_per_hour, r.attempts + 1
        FROM national.public_sources p WHERE p.id = intelligence.capture_source_for(r.tenant_id, r.url);
    END IF;
    PERFORM set_config('app.tenant_id', '', true), set_config('app.scope', '', true);
  END LOOP;
  PERFORM set_config('thyron.capture_queue', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.claim_web_captures(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.claim_web_captures(integer) TO thyron_worker;

-- The worker's result. A capture registers its WARC (and its screenshot,
-- when one was taken) as evidence of the case, acquired by the requester,
-- with the objects' records for retention and deletion; a refusal or a
-- failure is recorded with its reason. Returns the evidence item ids.
CREATE OR REPLACE FUNCTION intelligence.finish_web_capture(p_capture uuid, p_outcome text, p_reason_code text, p_detail text, p_http_status integer,
  p_final_url text, p_captured_at timestamptz, p_warc jsonb, p_screenshot jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE w record; c record; n integer; warc_id uuid; shot_id uuid; obj jsonb; kind text; new_id uuid;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'captures are finished in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_outcome NOT IN ('captured', 'refused', 'failed') THEN
    RAISE EXCEPTION 'unknown outcome' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('thyron.capture_queue', 'on', true);
  SELECT * INTO w FROM intelligence.web_captures WHERE id = p_capture FOR UPDATE;
  PERFORM set_config('thyron.capture_queue', '', true);
  IF w.id IS NULL OR w.status <> 'capturing' THEN
    RAISE EXCEPTION 'the capture is not being captured' USING ERRCODE = 'check_violation', HINT = 'intelligence.capture_final';
  END IF;
  PERFORM set_config('app.tenant_id', w.tenant_id::text, true), set_config('app.workspace_id', w.workspace_id::text, true),
          set_config('app.scope', 'workspace', true), set_config('app.actor_id', w.requested_by::text, true);
  IF p_outcome <> 'captured' THEN
    UPDATE intelligence.web_captures SET status = p_outcome, reason_code = COALESCE(p_reason_code, 'capture_failed'), detail = left(p_detail, 500),
           http_status = p_http_status, final_url = left(p_final_url, 2000), finished_at = now() WHERE id = w.id;
  ELSE
    SELECT * INTO c FROM intelligence.cases WHERE id = w.case_id;
    IF c.status NOT IN ('open', 'suspended') THEN
      UPDATE intelligence.web_captures SET status = 'refused', reason_code = 'case_not_open', detail = 'the case is no longer open', finished_at = now() WHERE id = w.id;
      PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.scope', '', true), set_config('app.actor_id', '', true);
      RETURN jsonb_build_object('status', 'refused');
    END IF;
    n := (SELECT count(*) FROM intelligence.web_captures x WHERE x.case_id = w.case_id AND x.status = 'captured') + 1;
    FOREACH kind IN ARRAY ARRAY['warc', 'screenshot'] LOOP
      obj := CASE kind WHEN 'warc' THEN p_warc ELSE p_screenshot END;
      CONTINUE WHEN obj IS NULL OR jsonb_typeof(obj) <> 'object';
      IF (obj ->> 'ref') IS DISTINCT FROM ('worm://evidence/' || w.tenant_id || '/' || (obj ->> 'sha256')) THEN
        RAISE EXCEPTION 'the stored object is not this tenant''s' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
      END IF;
      INSERT INTO compliance.stored_objects (tenant_id, ref, sha256, size_bytes, purpose, backend, version_id, retention_mode, retain_until, legal_hold)
      VALUES (w.tenant_id, obj ->> 'ref', obj ->> 'sha256', (obj ->> 'size')::bigint, 'evidence', obj ->> 'backend', obj ->> 'version_id',
              obj ->> 'retention_mode', (obj ->> 'retain_until')::timestamptz, COALESCE((obj ->> 'legal_hold')::boolean, false))
      ON CONFLICT (tenant_id, ref) DO NOTHING;
      INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, source_id, storage_ref, storage_version_id,
          sha256, size_bytes, acquired_at, acquired_by, acquisition_method, registered_by, media_type, capture_id)
      VALUES (w.tenant_id, w.workspace_id, w.case_id,
              left(c.case_number, 80) || '-WC' || lpad(n::text, 3, '0') || CASE kind WHEN 'warc' THEN '-WARC' ELSE '-PNG' END,
              left(CASE kind WHEN 'warc' THEN 'Forensic web capture (WARC) of ' ELSE 'Screenshot of ' END || w.url, 2000), NULL,
              obj ->> 'ref', obj ->> 'version_id', obj ->> 'sha256', (obj ->> 'size')::bigint, p_captured_at, w.requested_by,
              CASE kind WHEN 'warc' THEN 'Forensic web capture, WARC/1.1, by the capture worker' ELSE 'Forensic web capture, screenshot, by the capture worker' END,
              w.requested_by, CASE kind WHEN 'warc' THEN 'application/warc' ELSE 'image/png' END, w.id)
      RETURNING evidence_items.id INTO new_id;
      IF kind = 'warc' THEN warc_id := new_id; ELSE shot_id := new_id; END IF;
    END LOOP;
    IF warc_id IS NULL THEN
      RAISE EXCEPTION 'a capture holds a WARC' USING ERRCODE = 'check_violation', HINT = 'intelligence.evidence_invalid';
    END IF;
    PERFORM set_config('thyron.capture_queue', 'on', true);
    UPDATE intelligence.web_captures SET status = 'captured', http_status = p_http_status, final_url = left(p_final_url, 2000), captured_at = p_captured_at,
           warc_evidence_id = warc_id, screenshot_evidence_id = shot_id, detail = left(p_detail, 500), finished_at = now() WHERE id = w.id;
    PERFORM set_config('thyron.capture_queue', '', true);
  END IF;
  -- The outcome is announced (notifications, case webhooks): identifiers and codes only, never the page.
  PERFORM set_config('thyron.capture_announce', 'on', true);
  INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES (w.tenant_id, w.workspace_id, 'intelligence.web_capture.finished', 'web_capture', w.id, 'system', 'web-capture-worker',
          jsonb_build_object('capture_id', w.id, 'case_id', w.case_id, 'status', p_outcome, 'reason_code', CASE WHEN p_outcome = 'captured' THEN NULL ELSE COALESCE(p_reason_code, 'capture_failed') END,
                             'warc_evidence_id', warc_id, 'screenshot_evidence_id', shot_id));
  PERFORM set_config('thyron.capture_announce', '', true);
  PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.scope', '', true), set_config('app.actor_id', '', true);
  RETURN jsonb_build_object('status', p_outcome, 'warc_evidence_id', warc_id, 'screenshot_evidence_id', shot_id, 'tenant_id', w.tenant_id, 'case_id', w.case_id,
                            'workspace_id', w.workspace_id);
END
$$;
CREATE POLICY capture_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (current_setting('thyron.capture_announce', true) = 'on' AND event_type = 'intelligence.web_capture.finished' AND aggregate_type = 'web_capture');
REVOKE ALL ON FUNCTION intelligence.finish_web_capture(uuid, text, text, text, integer, text, timestamptz, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.finish_web_capture(uuid, text, text, text, integer, text, timestamptz, jsonb, jsonb) TO thyron_worker;

-- The queue in numbers, for the worker's metrics (THY-MON-52): no tenant identifiers.
CREATE OR REPLACE FUNCTION intelligence.web_capture_health() RETURNS TABLE (queued bigint, oldest_queued_seconds bigint, failed_24h bigint, captured_24h bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*) FILTER (WHERE status IN ('queued', 'capturing')),
         COALESCE(extract(epoch FROM now() - min(created_at) FILTER (WHERE status IN ('queued', 'capturing')))::bigint, 0),
         count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '24 hours'),
         count(*) FILTER (WHERE status = 'captured' AND finished_at > now() - interval '24 hours')
    FROM intelligence.web_captures
$$;
CREATE POLICY capture_health ON intelligence.web_captures FOR SELECT TO thyron_owner USING (security.worker_session());
REVOKE ALL ON FUNCTION intelligence.web_capture_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.web_capture_health() TO thyron_worker;

-- ---------------------------------------------------------------- licensed and partner feeds
CREATE TABLE intelligence.feed_licences (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL,
    workspace_id      uuid NOT NULL,
    source_id         uuid NOT NULL,
    licensor          text NOT NULL CHECK (length(licensor) BETWEEN 2 AND 200),
    licence_reference text NOT NULL CHECK (length(licence_reference) BETWEEN 3 AND 300),
    licence_terms     text NOT NULL CHECK (length(licence_terms) BETWEEN 5 AND 4000),
    permitted_uses    text[] NOT NULL CHECK (cardinality(permitted_uses) BETWEEN 1 AND 4
                        AND permitted_uses <@ ARRAY['monitoring', 'case_evidence', 'briefing', 'redistribution']),
    valid_from        date NOT NULL,
    valid_until       date,
    document_ref      text CHECK (length(document_ref) BETWEEN 3 AND 1000),
    status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked')),
    recorded_by       uuid NOT NULL REFERENCES identity.users(id),
    recorded_at       timestamptz NOT NULL DEFAULT now(),
    revoked_by        uuid REFERENCES identity.users(id),
    revoked_at        timestamptz,
    revoke_reason     text CHECK (length(revoke_reason) BETWEEN 5 AND 2000),
    UNIQUE (id, tenant_id),
    CHECK (valid_until IS NULL OR valid_until >= valid_from),
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
    FOREIGN KEY (source_id, tenant_id) REFERENCES intelligence.sources(id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);
CREATE INDEX feed_licences_source ON intelligence.feed_licences (source_id, status);

-- The licence a source collects under today, or NULL.
CREATE OR REPLACE FUNCTION intelligence.active_feed_licence(p_source uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT l.id FROM intelligence.feed_licences l
   WHERE l.source_id = p_source AND l.status = 'active' AND l.valid_from <= current_date AND (l.valid_until IS NULL OR l.valid_until >= current_date)
     AND 'monitoring' = ANY (l.permitted_uses)
   ORDER BY l.valid_until DESC NULLS FIRST, l.recorded_at DESC LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION intelligence.active_feed_licence(uuid) TO thyron_app, thyron_worker, thyron_owner;

CREATE OR REPLACE FUNCTION intelligence.check_feed_licence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'licences are revoked or expire, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'only the workspace''s administrators record feed licences' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO s FROM intelligence.sources WHERE id = NEW.source_id;
    IF s.id IS NULL OR s.workspace_id <> NEW.workspace_id OR s.source_type NOT IN ('licensed_feed', 'partner_feed') THEN
      RAISE EXCEPTION 'a feed licence is recorded for a licensed or partner feed of its workspace' USING ERRCODE = 'check_violation', HINT = 'intelligence.licence_invalid';
    END IF;
    IF current_user = 'thyron_app' THEN
      NEW.recorded_by := actor; NEW.recorded_at := now(); NEW.status := 'active'; NEW.revoked_by := NULL; NEW.revoked_at := NULL; NEW.revoke_reason := NULL;
    END IF;
    IF NEW.valid_until IS NOT NULL AND NEW.valid_until < current_date THEN
      RAISE EXCEPTION 'the licence has already ended' USING ERRCODE = 'check_violation', HINT = 'intelligence.licence_invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.source_id, NEW.licensor, NEW.licence_reference, NEW.licence_terms, NEW.permitted_uses, NEW.valid_from,
         NEW.valid_until, NEW.document_ref, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.workspace_id, OLD.source_id, OLD.licensor, OLD.licence_reference, OLD.licence_terms, OLD.permitted_uses,
         OLD.valid_from, OLD.valid_until, OLD.document_ref, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'a licence is never edited; record a new one' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'an ended licence is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.licence_ended';
  END IF;
  IF NEW.status = 'revoked' THEN
    IF NEW.revoke_reason IS NULL THEN
      RAISE EXCEPTION 'revoking a licence needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
    END IF;
    NEW.revoked_by := actor; NEW.revoked_at := now();
  ELSIF NEW.status = 'expired' THEN
    IF current_user = 'thyron_app' THEN
      RAISE EXCEPTION 'licences expire by date' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
    END IF;
  ELSE
    RAISE EXCEPTION 'a licence is only revoked or expired' USING ERRCODE = 'check_violation', HINT = 'intelligence.invalid_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER feed_licences_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.feed_licences
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_feed_licence();

-- A licence's end turns collection off on its source unless another licence covers it.
CREATE OR REPLACE FUNCTION intelligence.follow_feed_licence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status <> 'active' AND OLD.status = 'active' AND intelligence.active_feed_licence(NEW.source_id) IS NULL THEN
    PERFORM set_config('thyron.collector_follow', 'on', true);
    UPDATE intelligence.sources SET collection_enabled = false WHERE id = NEW.source_id AND tenant_id = NEW.tenant_id AND collection_enabled;
    PERFORM set_config('thyron.collector_follow', '', true);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER feed_licences_follow AFTER UPDATE ON intelligence.feed_licences
  FOR EACH ROW EXECUTE FUNCTION intelligence.follow_feed_licence();

-- Collection from a licensed or partner feed is switched on only under an active licence (item 148).
CREATE OR REPLACE FUNCTION intelligence.check_source_licence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.collection_enabled AND NEW.source_type IN ('licensed_feed', 'partner_feed') AND (TG_OP = 'INSERT' OR NOT OLD.collection_enabled)
     AND intelligence.active_feed_licence(NEW.id) IS NULL THEN
    RAISE EXCEPTION 'collection from a licensed or partner feed needs an active licence recorded for it'
      USING ERRCODE = 'check_violation', HINT = 'intelligence.licence_required';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sources_feed_licence BEFORE INSERT OR UPDATE ON intelligence.sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_source_licence();

-- Each collection run records the licence it ran under.
ALTER TABLE intelligence.collection_runs ADD COLUMN feed_licence_id uuid,
  ADD CONSTRAINT collection_runs_licence_fk FOREIGN KEY (feed_licence_id, tenant_id) REFERENCES intelligence.feed_licences(id, tenant_id);
CREATE OR REPLACE FUNCTION intelligence.stamp_run_licence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM intelligence.sources s WHERE s.id = NEW.source_id AND s.source_type IN ('licensed_feed', 'partner_feed')) THEN
    NEW.feed_licence_id := intelligence.active_feed_licence(NEW.source_id);
  ELSE
    NEW.feed_licence_id := NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER collection_runs_licence BEFORE INSERT ON intelligence.collection_runs
  FOR EACH ROW EXECUTE FUNCTION intelligence.stamp_run_licence();

-- The worker's daily round: licences past their end date expire (turning collection off as above).
CREATE OR REPLACE FUNCTION intelligence.expire_feed_licences() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'licences are expired in a worker session without tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.licence_expiry', 'on', true);
  UPDATE intelligence.feed_licences SET status = 'expired' WHERE status = 'active' AND valid_until < current_date;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.licence_expiry', '', true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION intelligence.expire_feed_licences() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.expire_feed_licences() TO thyron_worker;

ALTER TABLE intelligence.feed_licences ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence.feed_licences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON intelligence.feed_licences AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY licence_expiry ON intelligence.feed_licences FOR ALL TO thyron_owner
  USING (security.worker_session() AND COALESCE(current_setting('thyron.licence_expiry', true), '') = 'on')
  WITH CHECK (security.worker_session() AND COALESCE(current_setting('thyron.licence_expiry', true), '') = 'on');
REVOKE ALL ON intelligence.feed_licences FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON intelligence.feed_licences TO thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, source_id, licensor, licence_reference, licence_terms, permitted_uses, valid_from, valid_until, document_ref, recorded_by),
      UPDATE (status, revoke_reason) ON intelligence.feed_licences TO thyron_app;

-- ---------------------------------------------------------------- exports to customers' systems
-- Endpoints of the customer's own systems that receive case events, signed
-- with the endpoint's secret (held in the credential vault; the database
-- keeps its vault reference only). Payloads carry identifiers, codes and
-- hashes, never case content.
CREATE TABLE intelligence.case_webhook_endpoints (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    workspace_id  uuid NOT NULL,
    name          text NOT NULL CHECK (length(name) BETWEEN 3 AND 200),
    system_kind   text NOT NULL CHECK (system_kind IN ('siem', 'case_management', 'other')),
    url           text NOT NULL CHECK (url ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$' AND length(url) <= 2000),
    secret_ref    text NOT NULL CHECK (secret_ref ~ '^vault://[A-Za-z0-9/_.-]+$' AND length(secret_ref) <= 400),
    event_types   text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 10 AND event_types <@ ARRAY[
                    'intelligence.case.opened', 'intelligence.case.status_changed', 'intelligence.finding.released', 'intelligence.finding.withdrawn',
                    'intelligence.evidence.registered', 'intelligence.evidence.integrity_failed', 'intelligence.case.exported',
                    'intelligence.web_capture.finished']),
    status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'retired')),
    status_reason text CHECK (length(status_reason) BETWEEN 5 AND 2000),
    created_by    uuid NOT NULL REFERENCES identity.users(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id)
);

CREATE TABLE intelligence.case_webhook_deliveries (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL,
    workspace_id     uuid NOT NULL,
    endpoint_id      uuid NOT NULL,
    event_id         uuid NOT NULL,
    event_type       text NOT NULL,
    payload          jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 16384),
    status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'given_up')),
    attempts         integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
    next_attempt_at  timestamptz NOT NULL DEFAULT now(),
    last_status_code smallint CHECK (last_status_code BETWEEN 100 AND 599),
    last_error       text CHECK (length(last_error) <= 500),
    delivered_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (endpoint_id, event_id),
    FOREIGN KEY (endpoint_id, tenant_id) REFERENCES intelligence.case_webhook_endpoints(id, tenant_id)
);
CREATE INDEX case_webhook_deliveries_due ON intelligence.case_webhook_deliveries (next_attempt_at) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION intelligence.check_webhook_endpoint() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'endpoints are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.immutable';
  END IF;
  IF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_manages_workspace(NEW.tenant_id, NEW.workspace_id)) THEN
    RAISE EXCEPTION 'only the workspace''s administrators keep export endpoints' USING ERRCODE = 'insufficient_privilege', HINT = 'intelligence.not_permitted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN NEW.created_by := actor; NEW.created_at := now(); NEW.status := 'active'; NEW.status_reason := NULL; END IF;
    IF NOT security.module_enabled_in('integration', NEW.workspace_id) AND NOT security.module_enabled_in('evidence', NEW.workspace_id) THEN
      RAISE EXCEPTION 'exports to the customer''s systems need the integration or evidence module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.workspace_id, NEW.url, NEW.secret_ref, NEW.created_by, NEW.created_at) IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.workspace_id, OLD.url, OLD.secret_ref, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an endpoint''s address and secret never change; register a new endpoint' USING ERRCODE = 'check_violation', HINT = 'intelligence.immutable';
  END IF;
  IF OLD.status = 'retired' THEN
    RAISE EXCEPTION 'a retired endpoint is final' USING ERRCODE = 'check_violation', HINT = 'intelligence.endpoint_retired';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('paused', 'retired') AND (NEW.status_reason IS NULL OR NEW.status_reason IS NOT DISTINCT FROM OLD.status_reason) THEN
    RAISE EXCEPTION 'pausing or retiring an endpoint needs a reason' USING ERRCODE = 'check_violation', HINT = 'intelligence.reason_required';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER case_webhook_endpoints_authority BEFORE INSERT OR UPDATE OR DELETE ON intelligence.case_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION intelligence.check_webhook_endpoint();

-- One delivered event to the deliveries of the active endpoints that want it,
-- in the event's tenant and workspace (worker session; idempotent per endpoint and event).
CREATE POLICY webhook_fan_out_read ON events.outbox FOR SELECT TO thyron_owner
  USING (security.worker_session() AND COALESCE(current_setting('thyron.case_webhooks', true), '') = 'on');
CREATE OR REPLACE FUNCTION intelligence.enqueue_case_webhooks(p_event uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e record; n integer;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deliveries are queued by the worker, outside any tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.case_webhooks', 'on', true);
  SELECT o.id, o.tenant_id, o.workspace_id, o.event_type, o.aggregate_type, o.aggregate_id, o.payload, o.occurred_at INTO e FROM events.outbox o WHERE o.id = p_event;
  PERFORM set_config('thyron.case_webhooks', '', true);
  IF e.id IS NULL OR e.tenant_id IS NULL OR e.workspace_id IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('app.tenant_id', e.tenant_id::text, true), set_config('app.workspace_id', e.workspace_id::text, true), set_config('app.scope', 'workspace', true);
  INSERT INTO intelligence.case_webhook_deliveries (tenant_id, workspace_id, endpoint_id, event_id, event_type, payload)
  SELECT e.tenant_id, e.workspace_id, x.id, e.id, e.event_type,
         jsonb_build_object('id', e.id, 'type', e.event_type, 'occurred_at', e.occurred_at, 'aggregate_type', e.aggregate_type, 'aggregate_id', e.aggregate_id,
                            'workspace_id', e.workspace_id, 'data', intelligence.webhook_safe_payload(e.payload))
    FROM intelligence.case_webhook_endpoints x
   WHERE x.tenant_id = e.tenant_id AND x.workspace_id = e.workspace_id AND x.status = 'active' AND e.event_type = ANY (x.event_types)
  ON CONFLICT (endpoint_id, event_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.scope', '', true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION intelligence.enqueue_case_webhooks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.enqueue_case_webhooks(uuid) TO thyron_worker;

-- What leaves for the customer's system: identifiers, codes, hashes and dates only.
CREATE OR REPLACE FUNCTION intelligence.webhook_safe_payload(p jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(k, v), '{}') FROM jsonb_each(p) AS e(k, v)
   WHERE k IN ('case_id', 'case_type', 'classification', 'authorisation_id', 'from', 'to', 'finding_id', 'consequential', 'reviewed_by', 'evidence_id',
               'sha256', 'expected_sha256', 'observed_sha256', 'incident_id', 'export_id', 'item_count', 'manifest_sha256', 'capture_id', 'status',
               'warc_evidence_id', 'screenshot_evidence_id')
     AND jsonb_typeof(v) IN ('string', 'number', 'boolean') AND pg_column_size(v) <= 256
$$;

-- The dispatcher's queue across tenants, and each attempt's outcome.
CREATE POLICY webhook_queue ON intelligence.case_webhook_deliveries FOR ALL TO thyron_owner
  USING (security.worker_session() AND COALESCE(current_setting('thyron.case_webhooks', true), '') = 'on')
  WITH CHECK (security.worker_session() AND COALESCE(current_setting('thyron.case_webhooks', true), '') = 'on');
CREATE POLICY webhook_queue ON intelligence.case_webhook_endpoints FOR SELECT TO thyron_owner
  USING (security.worker_session() AND COALESCE(current_setting('thyron.case_webhooks', true), '') = 'on');
CREATE OR REPLACE FUNCTION intelligence.claim_case_webhooks(p_limit integer)
RETURNS TABLE (delivery_id uuid, tenant_id uuid, endpoint_id uuid, url text, secret_ref text, event_id uuid, event_type text, payload jsonb, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'deliveries are claimed in a worker session' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.case_webhooks', 'on', true);
  RETURN QUERY
  WITH due AS (
    SELECT d.id FROM intelligence.case_webhook_deliveries d JOIN intelligence.case_webhook_endpoints x ON x.id = d.endpoint_id AND x.status = 'active'
     WHERE d.status = 'pending' AND d.next_attempt_at <= now() ORDER BY d.next_attempt_at, d.id LIMIT greatest(1, least(p_limit, 100))
     FOR UPDATE OF d SKIP LOCKED)
  UPDATE intelligence.case_webhook_deliveries d SET next_attempt_at = now() + interval '5 minutes', attempts = d.attempts + 1
    FROM due, intelligence.case_webhook_endpoints x WHERE d.id = due.id AND x.id = d.endpoint_id
  RETURNING d.id, d.tenant_id, d.endpoint_id, x.url, x.secret_ref, d.event_id, d.event_type, d.payload, d.attempts;
  PERFORM set_config('thyron.case_webhooks', '', true);
END
$$;
REVOKE ALL ON FUNCTION intelligence.claim_case_webhooks(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.claim_case_webhooks(integer) TO thyron_worker;

-- Delivered (2xx), retried with back-off (network errors, 408, 429, 5xx; at most eight attempts) or given up (any other answer).
CREATE OR REPLACE FUNCTION intelligence.record_case_webhook_attempt(p_delivery uuid, p_status_code integer, p_error text, p_retry_after_seconds integer)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d record; outcome text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'attempts are recorded in a worker session' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('thyron.case_webhooks', 'on', true);
  SELECT * INTO d FROM intelligence.case_webhook_deliveries WHERE id = p_delivery FOR UPDATE;
  IF d.id IS NULL OR d.status <> 'pending' THEN
    PERFORM set_config('thyron.case_webhooks', '', true);
    RETURN 'unknown';
  END IF;
  outcome := CASE WHEN p_status_code BETWEEN 200 AND 299 THEN 'delivered'
                  WHEN (p_status_code IS NULL OR p_status_code IN (408, 429) OR p_status_code >= 500) AND d.attempts < 8 THEN 'retry'
                  ELSE 'given_up' END;
  UPDATE intelligence.case_webhook_deliveries SET
    status = CASE outcome WHEN 'retry' THEN 'pending' ELSE outcome END,
    last_status_code = p_status_code, last_error = left(p_error, 500),
    delivered_at = CASE WHEN outcome = 'delivered' THEN now() END,
    next_attempt_at = CASE WHEN outcome = 'retry' THEN now() + make_interval(secs => GREATEST(COALESCE(p_retry_after_seconds, 0), 30 * power(2, d.attempts - 1)::integer))
                           ELSE next_attempt_at END
   WHERE id = d.id;
  PERFORM set_config('thyron.case_webhooks', '', true);
  RETURN outcome;
END
$$;
REVOKE ALL ON FUNCTION intelligence.record_case_webhook_attempt(uuid, integer, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intelligence.record_case_webhook_attempt(uuid, integer, text, integer) TO thyron_worker;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intelligence.case_webhook_endpoints', 'intelligence.case_webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
      USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
      WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))', t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('GRANT SELECT ON %s TO thyron_app, thyron_worker', t);
  END LOOP;
END $$;
GRANT INSERT (id, tenant_id, workspace_id, name, system_kind, url, secret_ref, event_types, created_by), UPDATE (name, event_types, status, status_reason)
  ON intelligence.case_webhook_endpoints TO thyron_app;

-- Deliveries are bookkeeping of events the export already carries; the webhook secrets are vault references.
RESET ROLE;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('intelligence.case_webhook_deliveries', NULL, 'Delivery state of case events sent to the customer''s own systems; the events themselves are exported as records and audit events');
SET ROLE thyron_owner;

RESET ROLE;
