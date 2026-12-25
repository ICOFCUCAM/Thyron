-- THYRON database migration 0072: AI workers that start together register
-- the provider offer one after another (found by the reliability suite,
-- tests/reliability/ai-worker.test.ts, 2026-12-25).
--
-- global.register_ai_provider_offer (migration 0051) replaces the whole
-- offer: it deletes every row, then inserts the worker's list. Under READ
-- COMMITTED two workers starting at once both delete the old rows, and the
-- second insert then collides with the first one's committed rows
-- (ai_provider_offer_pkey), so a worker failed to start. A transaction-level
-- advisory lock makes the second wait for the first to commit; its delete
-- then sees and replaces the first one's rows. The function is otherwise
-- unchanged.

SET ROLE thyron_owner;

CREATE OR REPLACE FUNCTION global.register_ai_provider_offer(p_offer jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  -- One registration at a time: workers that start together each replace the whole offer.
  PERFORM pg_advisory_xact_lock(hashtext('global.ai_provider_offer'));
  IF jsonb_typeof(p_offer) <> 'array' OR jsonb_array_length(p_offer) > 200 THEN
    RAISE EXCEPTION 'the offer is a list of at most 200 entries' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_offer';
  END IF;
  DELETE FROM global.ai_provider_offer;
  INSERT INTO global.ai_provider_offer (provider, model, region, deployment_position, is_default, key_configured, streaming, media_capabilities)
  SELECT e->>'provider', e->>'model', e->>'region', (e->>'position')::integer, COALESCE((e->>'is_default')::boolean, false),
         COALESCE((e->>'key_configured')::boolean, false), COALESCE((e->>'streaming')::boolean, false),
         COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(e->'media_capabilities', '[]'))), '{}')
    FROM jsonb_array_elements(p_offer) e;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION global.register_ai_provider_offer(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.register_ai_provider_offer(jsonb) TO thyron_worker;

RESET ROLE;
