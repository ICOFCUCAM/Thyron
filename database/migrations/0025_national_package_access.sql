-- THYRON database migration 0025: the national configuration package read
-- with the caller's own rights (M11 security finding; ADR-0026 §1).
--   * national.configuration_package(uuid) ran with its owner's rights and
--     could be called by any role, so a national administrator could read
--     another country's whole package (residency, security requirements,
--     regulatory configuration, approved profiles) past the row-level
--     security that keeps national administrators in their own environment.
--     The API checked the environment first, so nothing leaked through it;
--     this closes the gap in the database itself;
--   * the function now runs with the caller's rights (SECURITY INVOKER), so
--     every table it reads applies the caller's row-level security, and only
--     the roles that need it may call it.
SET ROLE thyron_owner;

ALTER FUNCTION national.configuration_package(uuid) SECURITY INVOKER;
REVOKE ALL ON FUNCTION national.configuration_package(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION national.configuration_package(uuid) TO thyron_national_admin, thyron_platform_admin, thyron_app;

RESET ROLE;
