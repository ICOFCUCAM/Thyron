-- Assertion helpers for the database tests. Created by the superuser in a
-- schema that only exists in test databases.
CREATE SCHEMA test;
GRANT USAGE ON SCHEMA test TO PUBLIC;

-- Fails unless cond is true.
CREATE FUNCTION test.ok(cond boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF cond IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL: %', label;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

-- Runs stmt and fails unless it raises an error with the given SQLSTATE.
CREATE FUNCTION test.fails(stmt text, expected_state text, label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE got text; msg text;
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS got = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
    IF got <> expected_state THEN
      RAISE EXCEPTION 'FAIL: % (expected SQLSTATE %, got %: %)', label, expected_state, got, msg;
    END IF;
    RAISE NOTICE 'ok   % [% %]', label, got, msg;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (statement succeeded, expected SQLSTATE %)', label, expected_state;
END $$;

-- Runs stmt and fails if it raises any error.
CREATE FUNCTION test.succeeds(stmt text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RAISE NOTICE 'ok   %', label;
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'FAIL: % (% %)', label, SQLSTATE, SQLERRM;
END $$;

-- Sets the request context the way the API does, for the current transaction.
CREATE FUNCTION test.as_actor(p_role text, p_tenant uuid, p_workspace uuid, p_actor uuid, p_scope text DEFAULT '')
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.tenant_id',    COALESCE(p_tenant::text, ''), true);
  PERFORM set_config('app.workspace_id', COALESCE(p_workspace::text, ''), true);
  PERFORM set_config('app.actor_id',     COALESCE(p_actor::text, ''), true);
  PERFORM set_config('app.scope',        p_scope, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
END $$;
-- Ends a unit of change inside a test transaction, as a commit would: runs
-- deferred triggers now (configuration snapshots) and closes open
-- configuration versions, so the next change opens a new one.
CREATE FUNCTION test.next_change() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  PERFORM set_config('national.open_versions', '', true);
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA test TO PUBLIC;
