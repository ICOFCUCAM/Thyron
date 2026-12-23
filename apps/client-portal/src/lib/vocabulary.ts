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

// Intelligence (specification 19; milestone M18 F).
export const INTEL_MODULES = ['psi', 'threat_detection', 'crime_intel', 'media_monitoring'] as const;
export const SOURCE_TYPES = ['public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed', 'internal_report', 'citizen_submission'] as const;
export const RELIABILITY = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export const ALERT_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export const ALERT_STATUSES = ['open', 'acknowledged', 'escalated', 'dismissed', 'closed'] as const;
export const INDICATOR_TYPES = ['disinformation_narrative', 'impersonation', 'coordinated_inauthentic_behaviour', 'phishing_domain', 'malicious_url', 'threat_to_staff',
  'threat_to_facility', 'public_safety', 'cyber', 'other'] as const;
export const INDICATOR_STATUSES = ['active', 'expired', 'false_positive'] as const;
export const RULE_STATUSES = ['draft', 'active', 'retired'] as const;
export const TLP = ['white', 'green', 'amber', 'red'] as const;
export const CASE_TYPES = ['threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety', 'compliance', 'other'] as const;
export const CLASSIFICATIONS = ['internal', 'restricted', 'confidential', 'secret'] as const;
export const CASE_STATUSES = ['open', 'suspended', 'closed', 'archived'] as const;
export const ACCESS_LEVELS = ['read', 'contribute', 'manage'] as const;
export const CONFIDENCE = ['low', 'moderate', 'high'] as const;
export const CUSTODY_ACTIONS = ['accessed', 'copied', 'transferred', 'analysed', 'sealed', 'returned', 'disposed'] as const;
export const DSR_TYPES = ['access', 'rectification', 'erasure', 'restriction', 'portability', 'objection'] as const;
export const DATA_CLASSES = [
  'identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals', 'publishing_records',
  'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations', 'audit_events', 'commercial_records',
] as const;
export const RETENTION_ACTIONS = ['delete', 'anonymise', 'archive'] as const;
