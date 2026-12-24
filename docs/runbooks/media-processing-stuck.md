# Media processing stuck

| Field | Value |
|---|---|
| Alert | `ThyronMediaProcessingStuck` (THY-MON-54) |
| Severity | SEV3 |
| Routed to | platform-on-call (ticket, no page) |
| Rule file | [`infra/monitoring/rules/content-studio.yaml`](../../infra/monitoring/rules/content-studio.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment.

## Symptom

An uploaded media file has waited more than 30 minutes for processing
(`thyron_media_oldest_waiting_seconds`), or the studio worker has not sampled
its queues for 15 minutes while media jobs wait
(`thyron_studio_sample_timestamp_seconds`).

## Impact

Media stays in `processing`: it cannot be attached to a version, and
publications to image and video platforms (which need a rendition) wait or
fail with `publishing.media_required`. Text-only publishing is not affected.

## Severity

SEV3. No page. Handled in working hours unless a customer has an urgent
publication waiting on media (then raise to SEV2 by hand).

## Immediate actions

1. Check that the core API pods are running; the studio worker runs in every
   API replica every `STUDIO_INTERVAL_MS`. Its logs say `studio worker failed`
   or `studio queues could not be read` when a round fails, and
   `media processing failed; it will be retried` per failed job.
2. If the worker runs but jobs do not finish, check that `ffmpeg` and
   `ffprobe` are present at `MEDIA_FFMPEG_PATH` and `MEDIA_FFPROBE_PATH` in the
   image, and that `MEDIA_PROCESS_TIMEOUT_MS` is not lower than the time the
   largest allowed file needs.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer media while diagnosing.

```sql
SELECT status, count(*), min(created_at), max(attempts) FROM content.media_jobs GROUP BY status;
SELECT id, attempts, lease_until, last_error FROM content.media_jobs
 WHERE status IN ('queued', 'running') ORDER BY created_at LIMIT 20;
```

A job with many attempts and a `last_error` from the decoder is a file the
tools cannot read: after its last attempt the media is rejected
(`media.undecodable`) and the customer is told. A failed attempt waits a minute per attempt (`lease_until`)
before it is taken again.

## Escalation

Platform engineering if the tools crash on valid files (a new codec or a
regression in the image's ffmpeg); security on-call if a file appears to
exploit the decoder (crashes with unusual signals, time-outs on small files).

## Recovery

The alert clears when the oldest waiting job is younger than 30 minutes and
the worker samples again. Media rejected while the worker was broken can be
uploaded again by the customer.

## Post-incident

Record the cause and the fix in the ticket; if the alert fired more than
twice in a month or was not actionable, raise it at the monthly on-call
review (NFR-OB-05).
