-- THYRON database migration 0026: fixes found by the M11 load and
-- reliability tests.
--   * Analytics per account and per content item looked up metrics by a key
--     inside `dimension` with no index, so each row of a page scanned the
--     workspace's metrics (p95 of 6-15 s at 10 users against NFR-PF-04).
--     Two expression indexes serve those lookups.
--   * Two workers finishing jobs for the same item at once: the second
--     receipt tried to move the item from published to published and rolled
--     back the record of a post the platform had made. The receipt now locks
--     the item before reading its status.
--   * Exponential backoff never applied: GREATEST ignores NULL, so a failure
--     without a platform retry-after waited 1 second instead of 1, 2, 4 and 8
--     minutes.
SET ROLE thyron_owner;

CREATE INDEX metrics_by_account ON analytics.metrics (tenant_id, (dimension->>'account_id'), metric_code, measured_at DESC)
  WHERE dimension ? 'account_id';
CREATE INDEX metrics_by_asset ON analytics.metrics (tenant_id, (dimension->>'asset_id'), metric_code, measured_at DESC)
  WHERE dimension ? 'asset_id';

CREATE OR REPLACE FUNCTION publishing.record_receipt(j publishing.jobs, p_external_id text, p_url text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE rid uuid; asset uuid; st text;
BEGIN
  SELECT v.asset_id INTO asset FROM content.versions v WHERE v.id = j.version_id;
  SELECT s.status INTO st FROM content.assets s WHERE s.id = asset FOR UPDATE;
  INSERT INTO publishing.receipts (tenant_id, workspace_id, job_id, external_post_id, external_url, published_at, takedown_status)
  VALUES (j.tenant_id, j.workspace_id, j.id, p_external_id, p_url, now(), CASE WHEN st = 'withdrawn' THEN 'pending' ELSE 'none' END)
  RETURNING id INTO rid;
  UPDATE publishing.jobs SET status = 'completed', finished_at = now(), last_error = NULL, next_attempt_at = NULL WHERE id = j.id;
  IF st = 'approved' THEN
    PERFORM content.move_item(asset, 'published', NULL);
  END IF;
  RETURN rid;
END
$$;
REVOKE ALL ON FUNCTION publishing.record_receipt(publishing.jobs, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION publishing.finish_attempt(p_job uuid, p_outcome text, p_error_code text, p_error text, p_retryable boolean,
                                                     p_external_id text, p_url text, p_retry_after_seconds integer DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  j publishing.jobs := publishing.worker_job(p_job);
  delay interval;
BEGIN
  IF j.status <> 'started' THEN
    RAISE EXCEPTION 'only a started job finishes an attempt (it is %)', j.status USING ERRCODE = 'check_violation', HINT = 'publishing.not_started';
  END IF;
  IF p_outcome NOT IN ('succeeded', 'failed', 'ambiguous') OR (p_outcome = 'succeeded') <> (p_external_id IS NOT NULL)
     OR (p_outcome = 'failed' AND (p_error_code IS NULL OR p_retryable IS NULL)) THEN
    RAISE EXCEPTION 'an attempt succeeds with the platform''s post id, or fails with a code and whether it may be retried'
      USING ERRCODE = 'check_violation', HINT = 'publishing.outcome_invalid';
  END IF;
  UPDATE publishing.attempts SET finished_at = now(), outcome = p_outcome, error_code = p_error_code, error = left(p_error, 1000),
         retryable = CASE WHEN p_outcome = 'failed' THEN p_retryable END
   WHERE job_id = p_job AND attempt_no = j.attempts_made AND finished_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the attempt is not open' USING ERRCODE = 'check_violation', HINT = 'publishing.not_started';
  END IF;
  IF p_outcome = 'succeeded' THEN
    PERFORM publishing.record_receipt(j, p_external_id, p_url);
    RETURN 'completed';
  ELSIF p_outcome = 'ambiguous' THEN
    UPDATE publishing.jobs SET status = 'ambiguous', last_error = COALESCE(p_error_code, 'publishing.ambiguous'), next_attempt_at = now() + interval '1 minute' WHERE id = p_job;
    RETURN 'ambiguous';
  ELSIF p_retryable AND j.attempts_made < 5 THEN
    delay := CASE WHEN p_retry_after_seconds IS NOT NULL THEN make_interval(secs => LEAST(GREATEST(p_retry_after_seconds, 1), 86400))
                  ELSE make_interval(mins => (2 ^ (j.attempts_made - 1))::integer) END;
    UPDATE publishing.jobs SET status = 'queued', last_error = p_error_code, next_attempt_at = now() + delay WHERE id = p_job;
    RETURN 'queued';
  ELSE
    UPDATE publishing.jobs SET status = 'failed', last_error = p_error_code, finished_at = now() WHERE id = p_job;
    RETURN 'failed';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION publishing.finish_attempt(uuid, text, text, text, boolean, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION publishing.finish_attempt(uuid, text, text, text, boolean, text, text, integer) TO thyron_worker;

RESET ROLE;
