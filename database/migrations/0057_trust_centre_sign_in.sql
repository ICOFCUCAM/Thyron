-- THYRON database migration 0057: the customer security centre, sign-ins
-- (milestone M22 workstream A "Customer trust centre", D-45; premium upgrade
-- review items 201 and 203).
--
--   * Sign-in history (review 201): core-api records each sign-in session the
--     first time it sees it (identity.record_sign_in): the person, a hash of
--     the identity provider's session, the device it came from, the country
--     from the request's edge header where the deployment names one, the
--     sign-in methods (amr) and the sign-in time. No IP address is stored and
--     no third-party geolocation is used. The identity provider's session id
--     is kept so the session can be revoked there.
--   * Devices (review 201): a device is the browser's own random device id
--     (sent by the portals) or, without one, the coarse browser and system
--     name, stored as a SHA-256 per person. A device becomes trusted once a
--     sign-in from it completed without, or after, a step-up. Revoking a
--     device revokes its sessions; the next sign-in from it is new again.
--   * Risk-based sign-in (review 203): where the national environment
--     switches `risk_based_sign_in` on (configuration.feature_switches, off by
--     default, D-45), a sign-in from a new device or from a country the person
--     has not signed in from in 180 days needs a step-up: a multi-factor
--     sign-in within the step-up period (the existing RFC 9470 challenge of
--     migration-era M21). The person receives a notice. A person's first
--     sign-in is their baseline and needs none.
--   * Visibility: everyone sees their own sign-ins and devices; a tenant owner
--     sees the tenant's; a client admin sees the people of the workspaces they
--     administer who hold no tenant-level role. Writes go only through these
--     functions; every revocation is audited by the API in the same
--     transaction.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- tables
CREATE TABLE identity.known_devices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id       uuid NOT NULL REFERENCES identity.users(id),
    device_sha256 char(64) NOT NULL CHECK (device_sha256 ~ '^[0-9a-f]{64}$'),
    -- Coarse and non-identifying: "Firefox on Linux".
    label         text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    trusted_at    timestamptz,
    revoked_at    timestamptz,
    revoked_by    uuid REFERENCES identity.users(id),
    revoke_reason text CHECK (revoke_reason IS NULL OR length(btrim(revoke_reason)) BETWEEN 5 AND 500),
    UNIQUE (tenant_id, user_id, device_sha256),
    CONSTRAINT known_devices_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);

CREATE TABLE identity.sign_in_events (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES organisation.tenants(id),
    user_id              uuid NOT NULL REFERENCES identity.users(id),
    session_sha256       char(64) NOT NULL CHECK (session_sha256 ~ '^[0-9a-f]{64}$'),
    -- The identity provider's session id (the token's sid), to revoke it there; not a credential.
    broker_session_id    text CHECK (broker_session_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
    device_id            uuid NOT NULL REFERENCES identity.known_devices(id),
    country              char(2) CHECK (country ~ '^[A-Z]{2}$'),
    methods              text[] NOT NULL DEFAULT '{}' CHECK (cardinality(methods) <= 10),
    multi_factor         boolean NOT NULL,
    signed_in_at         timestamptz,
    seen_at              timestamptz NOT NULL DEFAULT now(),
    risk                 text[] NOT NULL DEFAULT '{}' CHECK (risk <@ ARRAY['new_device', 'unusual_country']::text[]),
    step_up_required     boolean NOT NULL DEFAULT false,
    step_up_satisfied_at timestamptz,
    revoked_at           timestamptz,
    revoked_by           uuid REFERENCES identity.users(id),
    revoke_reason        text CHECK (revoke_reason IS NULL OR length(btrim(revoke_reason)) BETWEEN 5 AND 500),
    UNIQUE (tenant_id, user_id, session_sha256),
    CONSTRAINT sign_in_events_step_up CHECK (step_up_required OR step_up_satisfied_at IS NULL),
    CONSTRAINT sign_in_events_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX sign_in_events_person ON identity.sign_in_events (tenant_id, user_id, seen_at DESC);
CREATE INDEX sign_in_events_tenant ON identity.sign_in_events (tenant_id, seen_at DESC);

-- ---------------------------------------------------------------- who oversees whom
-- True when the caller is the tenant's owner, or a client admin of a
-- workspace where the person holds an active membership and the person holds
-- no tenant-level role (a client admin never oversees a tenant owner).
CREATE OR REPLACE FUNCTION identity.actor_oversees_user(p_tenant uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT identity.actor_is_tenant_owner(p_tenant)
      OR (NOT EXISTS (SELECT 1 FROM identity.memberships t WHERE t.tenant_id = p_tenant AND t.user_id = p_user AND t.workspace_id IS NULL
                         AND t.status = 'active' AND (t.expires_at IS NULL OR t.expires_at > now()))
          AND EXISTS (SELECT 1 FROM identity.memberships me JOIN identity.memberships them
                              ON them.tenant_id = me.tenant_id AND them.workspace_id = me.workspace_id
                       WHERE me.tenant_id = p_tenant AND me.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                         AND me.role_code = 'client_admin' AND me.status = 'active' AND (me.expires_at IS NULL OR me.expires_at > now())
                         AND them.user_id = p_user AND them.status = 'active' AND (them.expires_at IS NULL OR them.expires_at > now())))
$$;
REVOKE ALL ON FUNCTION identity.actor_oversees_user(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.actor_oversees_user(uuid, uuid) TO thyron_app, thyron_owner;

-- ---------------------------------------------------------------- isolation
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['known_devices', 'sign_in_events'] LOOP
    EXECUTE format('ALTER TABLE identity.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE identity.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON identity.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON identity.%I FOR ALL TO thyron_owner
                      USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    EXECUTE format('CREATE POLICY own_or_overseen ON identity.%I FOR SELECT TO thyron_app
                      USING (tenant_id = security.current_tenant_id()
                             AND (user_id = security.current_actor_id() OR identity.actor_oversees_user(tenant_id, user_id)))', t);
    EXECUTE format('GRANT SELECT ON identity.%I TO thyron_app', t);
  END LOOP;
END $$;

-- The announcement of a risky sign-in, from the function below (the person's notice is written with it).
CREATE POLICY sign_in_announcements ON events.outbox FOR INSERT TO thyron_owner
  WITH CHECK (tenant_id = security.current_tenant_id() AND event_type LIKE 'identity.sign\_in.%' AND aggregate_type = 'sign_in');

-- ---------------------------------------------------------------- recording a sign-in
-- Called by core-api for a session it has not seen recently, in the
-- caller's own context (tenant and actor set). Idempotent: an existing
-- session returns its state (and, with a fresh multi-factor sign-in,
-- satisfies an open step-up). p_session and p_device are SHA-256 hex of the
-- session key and the device key, never the keys themselves.
CREATE OR REPLACE FUNCTION identity.record_sign_in(p_session text, p_broker_session text, p_device text, p_device_label text, p_country text,
  p_methods text[], p_mfa boolean, p_signed_in_at timestamptz, p_step_up_fresh boolean)
RETURNS TABLE (event_id uuid, created boolean, risk text[], step_up_required boolean, step_up_satisfied boolean, revoked boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); ev identity.sign_in_events; dev identity.known_devices;
        history boolean; r text[] := '{}'; on_ boolean; v_country char(2); ntc uuid := gen_random_uuid();
BEGIN
  IF tn IS NULL OR actor IS NULL THEN
    RAISE EXCEPTION 'a sign-in is recorded in its person''s own context' USING ERRCODE = 'insufficient_privilege', HINT = 'identity.not_permitted';
  END IF;
  IF p_session !~ '^[0-9a-f]{64}$' OR p_device !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'session and device are SHA-256 hashes' USING ERRCODE = 'check_violation', HINT = 'identity.sign_in_invalid';
  END IF;
  v_country := CASE WHEN p_country ~ '^[A-Z]{2}$' AND p_country NOT IN ('XX', 'ZZ', 'T1') THEN p_country END;  -- unknown or Tor markers count as none

  -- A page opens with several requests at once: the first records the session, the others wait for it and find it.
  PERFORM pg_advisory_xact_lock(hashtextextended('identity.sign_in|' || tn::text || '|' || actor::text || '|' || p_session, 0));
  SELECT * INTO ev FROM identity.sign_in_events x WHERE x.tenant_id = tn AND x.user_id = actor AND x.session_sha256 = p_session FOR UPDATE;
  IF ev.id IS NOT NULL THEN
    IF ev.step_up_required AND ev.step_up_satisfied_at IS NULL AND p_step_up_fresh AND ev.revoked_at IS NULL THEN
      UPDATE identity.sign_in_events x SET step_up_satisfied_at = now() WHERE x.id = ev.id RETURNING * INTO ev;
      UPDATE identity.known_devices d SET trusted_at = COALESCE(d.trusted_at, now()), last_seen_at = now() WHERE d.id = ev.device_id;
    END IF;
    RETURN QUERY SELECT ev.id, false, ev.risk, ev.step_up_required, ev.step_up_satisfied_at IS NOT NULL, ev.revoked_at IS NOT NULL;
    RETURN;
  END IF;

  INSERT INTO identity.known_devices AS d (tenant_id, user_id, device_sha256, label)
  VALUES (tn, actor, p_device, left(COALESCE(NULLIF(btrim(p_device_label), ''), 'Unknown device'), 100))
  ON CONFLICT (tenant_id, user_id, device_sha256) DO UPDATE SET last_seen_at = now(),
     -- A revoked device signing in again is a new device.
     trusted_at = CASE WHEN d.revoked_at IS NULL THEN d.trusted_at END, revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL
  RETURNING * INTO dev;

  history := EXISTS (SELECT 1 FROM identity.sign_in_events x WHERE x.tenant_id = tn AND x.user_id = actor);
  on_ := national.feature_switch(tn, 'risk_based_sign_in');
  IF on_ AND history THEN
    IF dev.trusted_at IS NULL THEN r := r || 'new_device'::text; END IF;
    IF v_country IS NOT NULL
       AND EXISTS (SELECT 1 FROM identity.sign_in_events x WHERE x.tenant_id = tn AND x.user_id = actor AND x.country IS NOT NULL
                      AND x.seen_at > now() - interval '180 days')
       AND NOT EXISTS (SELECT 1 FROM identity.sign_in_events x WHERE x.tenant_id = tn AND x.user_id = actor AND x.country = v_country
                          AND x.seen_at > now() - interval '180 days' AND x.revoked_at IS NULL) THEN
      r := r || 'unusual_country'::text;
    END IF;
  END IF;

  INSERT INTO identity.sign_in_events (tenant_id, user_id, session_sha256, broker_session_id, device_id, country, methods, multi_factor, signed_in_at, risk,
                                       step_up_required, step_up_satisfied_at)
  VALUES (tn, actor, p_session, p_broker_session, dev.id, v_country, COALESCE(p_methods[1:10], '{}'), COALESCE(p_mfa, false), p_signed_in_at, r,
          cardinality(r) > 0, CASE WHEN cardinality(r) > 0 AND p_step_up_fresh THEN now() END)
  RETURNING * INTO ev;
  IF cardinality(r) = 0 OR p_step_up_fresh THEN
    UPDATE identity.known_devices d SET trusted_at = COALESCE(d.trusted_at, now()) WHERE d.id = dev.id;
  END IF;

  IF cardinality(r) > 0 THEN
    -- The person is told, whatever else happens: a sign-in they did not make is theirs to report.
    INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
    VALUES (ntc, tn, NULL, 'identity.sign_in.risk_detected', 'sign_in', ev.id, 'system', NULL,
            jsonb_build_object('sign_in_id', ev.id, 'user_id', actor, 'risk', to_jsonb(r), 'step_up_satisfied', ev.step_up_satisfied_at IS NOT NULL));
    INSERT INTO notifications.notifications (tenant_id, workspace_id, user_id, kind, severity, subject_type, subject_id, params, event_id)
    VALUES (tn, NULL, actor, 'security.sign_in_risk', 'warning', 'sign_in', ev.id,
            jsonb_build_object('risk', to_jsonb(r), 'device', dev.label, 'country', v_country), ntc)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN QUERY SELECT ev.id, true, ev.risk, ev.step_up_required, ev.step_up_satisfied_at IS NOT NULL, false;
END
$$;
REVOKE ALL ON FUNCTION identity.record_sign_in(text, text, text, text, text, text[], boolean, timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.record_sign_in(text, text, text, text, text, text[], boolean, timestamptz, boolean) TO thyron_app;

-- ---------------------------------------------------------------- revocation
-- Revokes one session: the person's own, or one they oversee. Returns what
-- the API needs to end it at the identity provider too.
CREATE OR REPLACE FUNCTION identity.revoke_sign_in(p_event uuid, p_reason text)
RETURNS TABLE (id uuid, user_id uuid, subject text, broker_session_id text, already_revoked boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); ev identity.sign_in_events; was boolean;
BEGIN
  SELECT * INTO ev FROM identity.sign_in_events x WHERE x.id = p_event AND x.tenant_id = tn FOR UPDATE;
  IF ev.id IS NULL OR actor IS NULL OR (ev.user_id <> actor AND NOT identity.actor_oversees_user(tn, ev.user_id)) THEN
    RAISE EXCEPTION 'no such session' USING ERRCODE = 'no_data_found', HINT = 'request.not_found';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a revocation gives its reason (5 to 500 characters)' USING ERRCODE = 'check_violation', HINT = 'identity.reason_required';
  END IF;
  was := ev.revoked_at IS NOT NULL;
  IF NOT was THEN
    UPDATE identity.sign_in_events x SET revoked_at = now(), revoked_by = actor, revoke_reason = btrim(p_reason) WHERE x.id = ev.id;
  END IF;
  RETURN QUERY SELECT ev.id, ev.user_id, u.external_identity_id, ev.broker_session_id, was FROM identity.users u WHERE u.id = ev.user_id;
END
$$;

-- Revokes a device and every open session from it.
CREATE OR REPLACE FUNCTION identity.revoke_device(p_device uuid, p_reason text)
RETURNS TABLE (user_id uuid, subject text, broker_session_ids text[], sessions integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); dev identity.known_devices; ids text[]; n integer;
BEGIN
  SELECT * INTO dev FROM identity.known_devices d WHERE d.id = p_device AND d.tenant_id = tn FOR UPDATE;
  IF dev.id IS NULL OR actor IS NULL OR (dev.user_id <> actor AND NOT identity.actor_oversees_user(tn, dev.user_id)) THEN
    RAISE EXCEPTION 'no such device' USING ERRCODE = 'no_data_found', HINT = 'request.not_found';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a revocation gives its reason (5 to 500 characters)' USING ERRCODE = 'check_violation', HINT = 'identity.reason_required';
  END IF;
  UPDATE identity.known_devices d SET revoked_at = now(), revoked_by = actor, revoke_reason = btrim(p_reason), trusted_at = NULL WHERE d.id = dev.id;
  WITH x AS (UPDATE identity.sign_in_events e SET revoked_at = now(), revoked_by = actor, revoke_reason = btrim(p_reason)
              WHERE e.device_id = dev.id AND e.revoked_at IS NULL RETURNING e.broker_session_id)
  SELECT array_agg(broker_session_id) FILTER (WHERE broker_session_id IS NOT NULL), count(*) INTO ids, n FROM x;
  RETURN QUERY SELECT dev.user_id, u.external_identity_id, COALESCE(ids, '{}'), n FROM identity.users u WHERE u.id = dev.user_id;
END
$$;
REVOKE ALL ON FUNCTION identity.revoke_sign_in(uuid, text), identity.revoke_device(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.revoke_sign_in(uuid, text), identity.revoke_device(uuid, text) TO thyron_app;

-- The person whose broker sessions a caller may list or end: themselves or someone they oversee (NULL otherwise).
CREATE OR REPLACE FUNCTION identity.overseen_subject(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.external_identity_id FROM identity.users u
   WHERE u.id = p_user AND security.current_tenant_id() IS NOT NULL
     AND EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = security.current_tenant_id() AND m.user_id = p_user)
     AND (p_user = security.current_actor_id() OR identity.actor_oversees_user(security.current_tenant_id(), p_user))
$$;
REVOKE ALL ON FUNCTION identity.overseen_subject(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.overseen_subject(uuid) TO thyron_app;

RESET ROLE;
