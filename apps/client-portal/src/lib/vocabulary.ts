// Value lists of the contract the screens offer as choices. Labels come from
// the catalogues (app.<group>.<value>); the API validates every value.
import type { ContentStatus, ContentType, Period } from './types.js';

export const CONTENT_STATUSES: readonly ContentStatus[] = ['draft', 'in_review', 'approved', 'published', 'withdrawn', 'archived'];
export const CONTENT_TYPES: readonly ContentType[] = [
  'public_announcement', 'press_release', 'public_statement', 'policy_article', 'event_notice', 'fact_sheet', 'faq',
  'public_information', 'report', 'infographic', 'educational_video', 'short_video',
];
export const PERIODS: readonly Exclude<Period, 'custom'>[] = ['last_7_days', 'last_30_days', 'last_90_days'];
export const JOB_STATUSES = ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'] as const;
export const REPORT_TYPES = ['communications_summary', 'publishing_activity', 'monitoring_summary'] as const;
export const SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;
export const INCIDENT_CATEGORIES = ['public_safety', 'disinformation', 'account_compromise', 'unauthorised_publication', 'data_breach', 'service_outage', 'threat_to_staff', 'other'] as const;
export const INCIDENT_STATUSES = ['declared', 'responding', 'stabilised', 'resolved', 'closed'] as const;
export const INCIDENT_ACTION_TYPES = ['containment', 'communication', 'escalation', 'decision', 'note'] as const;
export const EXPORT_FORMATS = ['jsonl+files', 'csv+files', 'sql_dump'] as const;
export const DSR_TYPES = ['access', 'rectification', 'erasure', 'restriction', 'portability', 'objection'] as const;
export const DATA_CLASSES = [
  'identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals', 'publishing_records',
  'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations', 'audit_events', 'commercial_records',
] as const;
export const RETENTION_ACTIONS = ['delete', 'anonymise', 'archive'] as const;
