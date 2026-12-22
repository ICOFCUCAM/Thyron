-- Draft of THYRON's licence cancellation list (ADR-0035): every licence that
-- is suspended or terminated, as a thyron.licence-revocations/1 document
-- without its sequence. Run by THYRON commercial administration; set
-- "sequence" to one more than the last list issued, then sign it at the
-- signing ceremony (thyron-release revocations issue ... SIGNER).
--   psql -At -v reason_suspended='Suspended under the contract' \
--        -v reason_terminated='Contract terminated' -f revocation-draft.sql
SELECT jsonb_pretty(jsonb_build_object(
  'format', 'thyron.licence-revocations/1',
  'sequence', NULL,
  'issued_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'entries', COALESCE(jsonb_agg(jsonb_build_object(
      'licence_id', l.id,
      'status', l.status,
      'effective_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'reason', CASE l.status WHEN 'suspended' THEN :'reason_suspended' ELSE :'reason_terminated' END)
    ORDER BY l.id), '[]'::jsonb)))
  FROM commercial.licences l
 WHERE l.status IN ('suspended', 'terminated');
