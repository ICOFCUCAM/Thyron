# Audit-chain export format: `thyron.audit-chain/1`

THYRON keeps one hash chain of audit events per tenant (migration 0007). A
compliance officer or auditor exports a segment of their own tenant's chain
with `GET /api/v1/compliance/audit-chain/export?from_seq=&to_seq=` (at most
50 000 events; migration 0058, `compliance.export_audit_segment`). This file is
the contract between the exporter and the two verifiers in this folder. A
change to it is a new format version.

## Document

```json
{
  "format": "thyron.audit-chain/1",
  "chain_id": "<the tenant id>",
  "exported_at": "<RFC 3339, UTC>",
  "segment": { "from_seq": 1, "to_seq": 250, "anchor_prev_hash": "<64 hex>", "events": 250 },
  "head": { "last_seq": 250, "last_hash": "<64 hex>" },
  "hash": { "algorithm": "sha256", "encoding": "utf-8", "separator": "|", "nulls": "omitted", "fields": ["chain_id", "..."] },
  "events": [ { "chain_id": "...", "seq": "1", "...": "...", "prev_hash": "...", "row_hash": "..." } ],
  "export_sha256": "<64 hex>"
}
```

The API wraps the document in its usual envelope (`{"data": …, "meta": …}`);
both verifiers accept the envelope or the bare document.

## Each event

Every field is a **string, exactly as the database hashed it**, or `null`:

| field | text form |
|---|---|
| `chain_id`, `tenant_id`, `workspace_id`, `actor_id`, `object_id` | UUID, lower case |
| `seq` | decimal, no leading zeros |
| `actor_type`, `action`, `object_type`, `outcome`, `reason`, `request_id` | as stored |
| `ip_address` | PostgreSQL `inet` text, without a `/32` or `/128` suffix |
| `details` | PostgreSQL `jsonb` text (keys in its stored order, `", "` and `": "` separators) |
| `occurred_at` | UTC, `YYYY-MM-DDTHH:MM:SS.ffffff` (six digits, no offset) |
| `prev_hash`, `row_hash` | 64 lower-case hexadecimal digits |

## Rules a verifier checks

1. **Row hash.** `row_hash = SHA-256(UTF-8(join("|", F)))`, where `F` is the
   non-null values of `chain_id, seq, tenant_id, workspace_id, actor_type,
   actor_id, action, object_type, object_id, outcome, reason, request_id,
   ip_address, details, occurred_at, prev_hash`, in that order. Null fields
   are left out (not written as empty strings).
2. **Link.** Each event's `prev_hash` is the previous event's `row_hash`. The
   first event of the chain (`seq` 1) has 64 zeros; a segment that starts later
   starts at `segment.anchor_prev_hash`, which the customer can match against
   the `row_hash` of the last event of their previous export.
3. **Order.** `seq` runs from `segment.from_seq` without gaps; every event
   carries the document's `chain_id`; `segment.events` is the number of events.
4. **Head.** When the segment ends at the head, the last `row_hash` equals
   `head.last_hash`. To detect a rewritten chain, keep the head hash of each
   export and pass it next time (`--expect-head`); a chain that was rewritten
   and rehashed from an earlier point no longer reaches the head you kept.
5. **Transit.** `export_sha256 = SHA-256(canonical JSON of the document
   without export_sha256)`: keys sorted, no whitespace, non-ASCII characters
   written as themselves (Python `json.dumps(sort_keys=True,
   separators=(",", ":"), ensure_ascii=False)`). This detects a file changed
   after export; it is not a signature.

What it proves: no event of the segment was changed, removed, inserted or
reordered since it was written, and the segment continues the one you checked
before. What it does not prove: that THYRON recorded every action (that is the
audit design, specification 08 §7), or who produced the file (there is no
signature in version 1; an owner decision may add one).

The server checks each export itself before it answers; a mismatch is
recorded (`thyron_audit_chain_exports_total{result="broken"}`) and raises
THY-MON-61 (docs/runbooks/audit-chain-export-failing.md).
