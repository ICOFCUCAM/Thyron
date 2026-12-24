import { AccountsController } from './accounts/accounts.controller';
import { CONNECTORS, connectorsFromEnv, type ConnectorRegistry } from './accounts/connectors';
import { CREDENTIAL_VAULT, KvVault, MemoryVault, type CredentialVault } from './accounts/vault';
import { DynamicModule, Module } from '@nestjs/common';
import { AiController } from './ai/ai.controller';
import { LLM_PROVIDER, type LlmProvider, type ProviderChain } from './ai/gateway';
import { AI_SETTINGS, AiRunner, WORKER_POOL } from './ai/runner';
import { aiResolverFromConfig } from './ai/providers-config';
import { AiControlsController } from './ai/ai-controls.controller';
import { AiControlsStaffController } from './global/ai-controls.controller';
import type { AiChainResolver } from './ai/chain-resolver';
import { AI_MEDIA_FETCHER, EgressMediaFetcher } from './ai/media';
import { AiStreamHub } from './ai/stream-hub';
import { ContentController } from './content/content.controller';
import { EditorialController } from './content/editorial.controller';
import { CampaignsController, PublishingController } from './publishing/publishing.controller';
import { PUBLISHING_SETTINGS, PublishingRunner } from './publishing/runner';
import { AnalyticsController } from './analytics/analytics.controller';
import { CasesController } from './intelligence/cases.controller';
import { IncidentsController } from './intelligence/incidents.controller';
import { ComplianceController } from './compliance/compliance.controller';
import { EVIDENCE_SETTINGS, EVIDENCE_STORE, type EvidenceStore } from './intelligence/evidence-store';
import { evidenceStoreFromConfig } from './intelligence/evidence-backends';
import { IntelligenceController } from './intelligence/intelligence.controller';
import { CaseCollaborationController } from './intelligence/case-collaboration.controller';
import { CaseIntegrationsController } from './intelligence/case-integrations.controller';
import { BriefingNotesController } from './intelligence/briefing-notes.controller';
import { CASE_WEBHOOK_SENDER, CASE_WEBHOOK_SETTINGS, CaseWebhookRunner, CaseWebhookSubscriber, HttpsWebhookSender, type WebhookSender } from './intelligence/case-webhooks';
import { MONITORING_SETTINGS, MonitoringRunner } from './intelligence/monitoring.runner';
import { CollectionController } from './intelligence/collection.controller';
import { ThreatController } from './intelligence/threat.controller';
import { COLLECTOR_SETTINGS, COLLECTORS, CollectorService, defaultCollectors } from './intelligence/collectors/collector.service';
import type { Collector } from './intelligence/collectors/types';
import { PublicSourcesController } from './national/public-sources.controller';
import { TENANT_DELETION_SETTINGS, TenantDeletionRunner } from './portability/deletion.runner';
import { DATA_EXPORT_SETTINGS, DataExportRunner } from './portability/export.runner';
import { PortabilityController } from './portability/portability.controller';
import { DeploymentRegistrationsController } from './portability/registrations.controller';
import { TenantDeletionsController } from './portability/tenant-deletions.controller';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { AuthGuard, STAFF_VERIFIER, TOKEN_VERIFIER } from './auth/auth.guard';
import { RolesGuard } from './auth/roles.guard';
import type { TokenVerifier } from './auth/token-verifier';
import { APP_CONFIG, commercialLifecycleSpacingSeconds, partnerExpirySpacingSeconds, type AppConfig } from './config/config';
import { DbService, PG_POOL } from './db/db.service';
import { STAFF_POOL, StaffDbService } from './db/staff-db.service';
import { GlobalAdminController } from './global/admin.controller';
import { CatalogueController } from './global/catalogue.controller';
import { HealthController } from './health/health.controller';
import { ProblemFilter } from './http/problem.filter';
import { IdentityController } from './identity/identity.controller';
import { LOGGER } from './logger.provider';
import { NationalController } from './national/national.controller';
import { OrganisationController } from './organisation/organisation.controller';
import { TenantsController } from './global/tenants.controller';
import { METRICS, MetricsRegistry } from './metrics/registry';
import { ResidencyGuard } from './region/residency';
import { PartnersController } from './global/partners.controller';
import { FinanceController } from './global/finance.controller';
import { CapacityController } from './commercial/capacity.controller';
import { TenantRateLimitGuard } from './commercial/capacity';
import { PARTNER_EXPIRY_POOL, PARTNER_EXPIRY_SETTINGS, PartnerExpiryRunner } from './global/partner-expiry.runner';
import { ContractLifecycleController } from './global/contract-lifecycle.controller';
import { COMMERCIAL_LIFECYCLE_POOL, COMMERCIAL_LIFECYCLE_SETTINGS, CommercialLifecycleRunner } from './global/commercial-lifecycle.runner';
import { CommercialLifecycleController } from './organisation/commercial-lifecycle.controller';
import { OwnMentionController } from './intelligence/own-mention.controller';
import { PlatformOperationsController } from './global/operations.controller';
import { ComplianceOperationsController } from './compliance/operations.controller';
import { OPERATIONS_SETTINGS, OperationsRunner } from './compliance/operations.runner';
import { brokerSubscriber, EVENT_SUBSCRIBERS, OutboxRelay, RELAY_POOL, RELAY_SETTINGS, type BrokerAdapter, type EventSubscriber } from './events/relay';
import { brokerFromConfig } from './events/nats';
import { READ_POOL, READ_SETTINGS, ReadDbService } from './db/read-db.service';
import { TENANT_CACHE_SETTINGS, TenantCache } from './db/tenant-cache';
import { RUM_SETTINGS, RumController } from './metrics/rum.controller';
import { EMAIL_ADAPTER, NotificationsSubscriber, type EmailAdapter } from './notifications/notifications';
import { NotificationsController, StaffNotificationsController } from './notifications/notifications.controller';
import { EmailEventsController } from './notifications/email-events.controller';
import { LIVE_SETTINGS, LiveChangeSubscriber, LiveController, LiveHub } from './intelligence/live';
import { SearchController } from './intelligence/search.controller';
import { EnrichmentController } from './intelligence/enrichment.controller';
import { AlertingController } from './intelligence/alerting.controller';
import { ENRICHMENT_SETTINGS, EnrichmentRunner } from './intelligence/enrichment.runner';
import { flyttmailFromConfig } from './notifications/flyttmail';
import { CommentsController, DraftController, StudioController } from './studio/studio.controller';
import { StyleGuidesController, TemplatesController, VariantsController } from './studio/library.controller';
import { MediaController, MediaDeliveryController } from './studio/media.controller';
import { BestTimesController, CampaignPlannerController, InboxController, PendingApprovalsController } from './studio/planner.controller';
import { STUDIO_SETTINGS, StudioRunner } from './studio/studio.runner';
import { CollaborationController } from './integrations/collaboration.controller';
import { ExchangeController } from './integrations/exchange.controller';
import { ExternalAccessController } from './integrations/external-access.controller';
import { FederationController, ScimController } from './integrations/federation.controller';
import { SecurityCentreController } from './trust/security-centre.controller';
import { SignInRecorder } from './trust/sign-in';
import { TransparencyStaffController } from './trust/transparency.controller';
import { TrustController } from './trust/trust.controller';
import { brokerFromEnv, IDENTITY_BROKER, SimulatedIdentityBroker, type IdentityBroker } from './integrations/identity-broker';
import { IntegrationsController } from './integrations/integrations.controller';
import { InProcessLiveChannel, LIVE_CHANNEL, type LiveChannel } from './integrations/live';
import { SafeHttpsTransport, type OutboundTransport } from './integrations/outbound';
import { PARTNER_VERIFIER, PartnerPortalController, partnerVerifierFromConfig } from './integrations/partner-portal.controller';
import { SuccessController } from './success/success.controller';
import { SuccessStaffController } from './success/success-staff.controller';
import { PersonalController } from './integrations/personal.controller';
import { PublicApiController } from './integrations/public-api.controller';
import { ReliabilityController, ServiceLevelReportsController } from './reliability/reliability.controller';
import { RELIABILITY_SETTINGS, ReliabilityRunner } from './reliability/reliability.runner';
import { PublicStatusController, StaffStatusController } from './reliability/status.controller';
import { readStatusSecrets, STATUS_SECRETS } from './reliability/status-links';
import { StaffSupportController, SupportController } from './reliability/support.controller';
import { INTEGRATIONS_SETTINGS, IntegrationsRunner, PUSH_SENDER, pushSenderFromEnv, WEBHOOK_TRANSPORT } from './integrations/runner';
import type { WebPushSender } from './integrations/webpush';
import { WebhooksSubscriber } from './integrations/webhooks';
import { WORKPLACE_CONNECTORS, workplaceFromEnv, type WorkplaceRegistry } from './integrations/workplace';
import { AssuranceController } from './assurance/assurance.controller';
import { CONTROL_EVIDENCE_POOL, CONTROL_EVIDENCE_SETTINGS, ControlEvidenceRunner } from './assurance/control-evidence.runner';
import { SecurityDisclosureController } from './assurance/security.controller';
import { KeyServiceHealth } from './keys/key-health';
import { KEY_SERVICE, SimulatorKeyService, VaultTransitKeyService, type KeyService } from './keys/key-service';
import { keyringCodec, poolKeyMaterial, ProtectedVault, TENANT_KEYRING, TenantKeyring } from './keys/keyring';
import { KeyProtectionController } from './keys/keys.controller';

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  verifier: TokenVerifier;
  /** Global control plane (ADR-0025): both set, or both null on a customer-facing instance. */
  staffPool: Pool | null;
  staffVerifier: TokenVerifier | null;
  /** Account control plane (M5): the credential vault and the platform connectors. Defaults: from configuration. */
  vault?: CredentialVault;
  connectors?: ConnectorRegistry;
  /** AI orchestration (M6), publishing (M8) and monitoring (M9): the workers' pool (a thyron_worker login) and the LLM provider. Without the pool, both workers are off. */
  workerPool?: Pool | null;
  llm?: LlmProvider | ProviderChain | AiChainResolver | null;
  /** Evidence (M9 part 2): the write-once evidence store. Default: from configuration. */
  evidenceStore?: EvidenceStore;
  /** The partner-expiry check's own login (M16, migration 0032): the global control plane (and development). Without it, the check is off here. */
  partnerExpiryPool?: Pool | null;
  /** The contract-lifecycle check's own login (M18, migration 0035): the global control plane (and development). Without it, the check is off here. */
  commercialLifecyclePool?: Pool | null;
  /** Prometheus series of this process (M15). Default: a registry of its own. */
  metrics?: MetricsRegistry;
  /** Public-information collector types (M17, migration 0034). Default: feed, web page and platform API (adapters from configuration). */
  collectors?: Collector[];
  /** The outbox relay's own login (M18; a member of thyron_relay). Without it, no relay runs here. */
  relayPool?: Pool | null;
  /** Further subscribers of the relay, after the built-in notifications service (for example brokerSubscriber(adapter)). */
  eventSubscribers?: EventSubscriber[];
  /** Notification e-mail (M18). Default: the adapter NOTIFICATION_EMAIL_PROVIDER names (M19: flyttmail), or none: then no e-mail is queued or sent. */
  emailAdapter?: EmailAdapter | null;
  /** Case-event webhooks to customers' systems (M21). Default: the built-in https sender. */
  webhookSender?: WebhookSender;
  /** M21 integrations. Defaults: from the deployment's variables (identity broker, VAPID keys, workplace connectors), a safe HTTPS transport, an in-process live channel. */
  identityBroker?: IdentityBroker | null;
  pushSender?: WebPushSender | null;
  webhookTransport?: OutboundTransport;
  workplace?: WorkplaceRegistry;
  liveChannel?: LiveChannel;
  /** The partner portal's verifier (the partner identity provider). Default: from PARTNER_OIDC_*; null: the portal answers 404. */
  partnerVerifier?: TokenVerifier | null;
  /** Customer-managed keys (M22): the key service. Default: the one KEY_SERVICE names, or none. */
  keyService?: KeyService | null;
  /** The control-evidence collectors' own login (M22; a member of thyron_platform_admin). Without it, no scheduled collection here. */
  controlEvidencePool?: Pool | null;
  /** M22: a read replica's pool (thyron_app login) for dashboards and analytics. Default: none (the primary answers). */
  readPool?: Pool | null;
  /** M22: the relay's message broker. Default: the one EVENT_BROKER names (none: in-process delivery only). */
  broker?: BrokerAdapter | null;
}

/**
 * The core API is a modular monolith (ADR-0024). M1 holds the identity
 * module, M2 the global control plane and M3 the national configuration engine; later milestones add one Nest module per bounded context, matching
 * the service boundaries in specification 05, so any of them can be split out.
 */
@Module({})
export class AppModule {
  static register(deps: AppDeps): DynamicModule {
    const emailAdapter = deps.emailAdapter !== undefined ? deps.emailAdapter : emailFromConfig(deps.config);
    const metrics = deps.metrics ?? new MetricsRegistry();
    // Customer-managed keys (M22): one key ring per process, used by the evidence store and the credential vault.
    const keyService = deps.keyService !== undefined ? deps.keyService : keyServiceFromConfig(deps.config);
    const keyring = new TenantKeyring(poolKeyMaterial(deps.pool), keyService, { cacheTtlMs: deps.config.KEY_CACHE_TTL_SECONDS * 1000 });
    // The relay's broker (M22), only on a process that runs the relay; in-process delivery is the default.
    const broker = deps.relayPool ? (deps.broker !== undefined ? deps.broker : brokerFromConfig(deps.config, process.env)) : null;
    return {
      module: AppModule,
      controllers: [HealthController, IdentityController, CatalogueController, GlobalAdminController, NationalController, TenantsController, OrganisationController,
        AccountsController, AiController, ContentController, EditorialController, PublishingController, CampaignsController,
        AnalyticsController, IntelligenceController, CasesController, IncidentsController, ComplianceController, DeploymentRegistrationsController, PortabilityController,
        TenantDeletionsController, PartnersController, PublicSourcesController, CollectionController, ThreatController, FinanceController, CapacityController,
        ContractLifecycleController, CommercialLifecycleController, OwnMentionController, NotificationsController, StaffNotificationsController,
        PlatformOperationsController, ComplianceOperationsController, EmailEventsController, AiControlsController, AiControlsStaffController,
        LiveController, SearchController, EnrichmentController, AlertingController,
        CaseCollaborationController, CaseIntegrationsController, BriefingNotesController,
        DraftController, CommentsController, StudioController, TemplatesController, StyleGuidesController, VariantsController, MediaController,
        MediaDeliveryController, CampaignPlannerController, BestTimesController, InboxController, PendingApprovalsController,
        CollaborationController, PersonalController, ExternalAccessController, IntegrationsController, FederationController, ScimController, PublicApiController,
        ExchangeController, PartnerPortalController, SecurityCentreController, TrustController, TransparencyStaffController,
        KeyProtectionController, AssuranceController, SecurityDisclosureController, RumController,
        ReliabilityController, ServiceLevelReportsController, StaffStatusController, PublicStatusController, SupportController, StaffSupportController,
        SuccessController, SuccessStaffController],
      providers: [
        { provide: APP_CONFIG, useValue: deps.config },
        { provide: LOGGER, useValue: deps.logger },
        { provide: PG_POOL, useValue: deps.pool },
        { provide: TOKEN_VERIFIER, useValue: deps.verifier },
        { provide: STAFF_POOL, useValue: deps.staffPool },
        { provide: STAFF_VERIFIER, useValue: deps.staffVerifier },
        { provide: CREDENTIAL_VAULT, useValue: new ProtectedVault(deps.vault ?? vaultFromConfig(deps.config), keyring) },
        { provide: KEY_SERVICE, useValue: keyService },
        { provide: TENANT_KEYRING, useValue: keyring },
        KeyServiceHealth,
        { provide: CONTROL_EVIDENCE_POOL, useValue: deps.controlEvidencePool ?? null },
        { provide: CONTROL_EVIDENCE_SETTINGS, useValue: { artefactsDir: deps.config.CONTROL_EVIDENCE_ARTEFACTS_DIR ?? null } },
        ControlEvidenceRunner,
        { provide: CONNECTORS, useValue: deps.connectors ?? connectorsFromEnv(process.env, deps.config.NODE_ENV === 'production') },
        { provide: WORKER_POOL, useValue: deps.workerPool ?? null },
        { provide: EVIDENCE_STORE, useValue: deps.evidenceStore ?? evidenceStoreFromConfig(deps.config, keyringCodec(keyring)) },
        { provide: EVIDENCE_SETTINGS, useValue: { maxBytes: deps.config.EVIDENCE_MAX_BYTES, exportMaxBytes: deps.config.EVIDENCE_EXPORT_MAX_BYTES } },
        { provide: LLM_PROVIDER, useValue: deps.llm !== undefined ? deps.llm : aiResolverFromConfig(deps.config, process.env, deps.logger) },
        // Public media for speech and image text extraction (M21): fetched under the collectors' egress rules, only where the deployment allows hosts.
        { provide: AI_MEDIA_FETCHER, useValue: (deps.config.COLLECTOR_EGRESS_ALLOWED_HOSTS ?? []).length > 0 ? new EgressMediaFetcher(collectorSettings(deps.config).policy) : null },
        AiStreamHub,
        { provide: AI_SETTINGS, useValue: { disclosureLabel: deps.config.AI_DISCLOSURE_LABEL, runOnRequest: deps.config.AI_RUN_ON_REQUEST, shutdownGraceMs: deps.config.WORKER_SHUTDOWN_GRACE_MS } },
        { provide: METRICS, useValue: metrics },
        ResidencyGuard,
        SignInRecorder,
        DbService,
        StaffDbService,
        // Performance and scale (M22): the read replica (off unless DATABASE_READ_URL), the per-tenant dashboard cache
        // (off unless DASHBOARD_CACHE_TTL_SECONDS) and real-user monitoring (off unless RUM_ENABLED).
        { provide: READ_POOL, useValue: deps.readPool ?? null },
        { provide: READ_SETTINGS, useValue: { maxLagSeconds: deps.config.READ_REPLICA_MAX_LAG_SECONDS, retryAfterMs: 30000, lagCheckMs: 5000 } },
        ReadDbService,
        { provide: TENANT_CACHE_SETTINGS, useValue: { ttlSeconds: deps.config.DASHBOARD_CACHE_TTL_SECONDS ?? 0, maxEntries: deps.config.DASHBOARD_CACHE_MAX_ENTRIES ?? 5000 } },
        TenantCache,
        { provide: RUM_SETTINGS, useValue: { enabled: deps.config.RUM_ENABLED === true, countryHeader: deps.config.RUM_COUNTRY_HEADER?.toLowerCase() ?? null,
          countries: deps.config.RUM_COUNTRIES ?? [], maxPerSecond: deps.config.RUM_MAX_BEACONS_PER_SECOND ?? 200, allowedOrigins: deps.config.WEB_ALLOWED_ORIGINS ?? [] } },
        AiRunner,
        { provide: PUBLISHING_SETTINGS, useValue: { runOnRequest: deps.config.PUBLISHING_RUN_ON_REQUEST,
          mediaDelivery: deps.config.MEDIA_DELIVERY_BASE_URL && deps.config.MEDIA_DELIVERY_SIGNING_KEY
            ? { baseUrl: deps.config.MEDIA_DELIVERY_BASE_URL, key: deps.config.MEDIA_DELIVERY_SIGNING_KEY, ttlSeconds: deps.config.MEDIA_DELIVERY_TTL_SECONDS } : null } },
        { provide: STUDIO_SETTINGS, useValue: {
          tools: deps.config.MEDIA_FFMPEG_PATH && deps.config.MEDIA_FFPROBE_PATH
            ? { ffmpeg: deps.config.MEDIA_FFMPEG_PATH, ffprobe: deps.config.MEDIA_FFPROBE_PATH, timeoutMs: deps.config.MEDIA_PROCESS_TIMEOUT_MS } : null,
          refreshWindowSeconds: deps.config.TOKEN_REFRESH_WINDOW_SECONDS, inboxRetentionDays: deps.config.INBOX_RETENTION_DAYS ?? null,
          inboxIntervalSeconds: deps.config.INBOX_SYNC_INTERVAL_SECONDS } },
        StudioRunner,
        PublishingRunner,
        { provide: MONITORING_SETTINGS, useValue: { runOnRequest: deps.config.MONITORING_RUN_ON_REQUEST, maintenanceIntervalMs: deps.config.MONITORING_MAINTENANCE_INTERVAL_MS } },
        MonitoringRunner,
        { provide: COLLECTOR_SETTINGS, useValue: collectorSettings(deps.config) },
        { provide: COLLECTORS, useValue: deps.collectors ?? defaultCollectors(deps.config.COLLECTOR_SIMULATED_PLATFORM ?? null) },
        CollectorService,
        { provide: DATA_EXPORT_SETTINGS, useValue: { runOnRequest: deps.config.DATA_EXPORT_RUN_ON_REQUEST, pageSize: deps.config.DATA_EXPORT_PAGE_SIZE } },
        DataExportRunner,
        { provide: TENANT_DELETION_SETTINGS, useValue: { batchSize: deps.config.TENANT_DELETION_BATCH_SIZE } },
        TenantDeletionRunner,
        { provide: PARTNER_EXPIRY_POOL, useValue: deps.partnerExpiryPool ?? null },
        { provide: PARTNER_EXPIRY_SETTINGS, useValue: { noticeDays: deps.config.PARTNER_EXPIRY_NOTICE_DAYS, region: deps.config.THYRON_REGION ?? null,
          minSpacingSeconds: partnerExpirySpacingSeconds(deps.config) } },
        PartnerExpiryRunner,
        { provide: COMMERCIAL_LIFECYCLE_POOL, useValue: deps.commercialLifecyclePool ?? null },
        { provide: COMMERCIAL_LIFECYCLE_SETTINGS, useValue: { region: deps.config.THYRON_REGION ?? null, minSpacingSeconds: commercialLifecycleSpacingSeconds(deps.config) } },
        CommercialLifecycleRunner,
        { provide: EMAIL_ADAPTER, useValue: emailAdapter },
        { provide: RELAY_POOL, useValue: deps.relayPool ?? null },
        { provide: RELAY_SETTINGS, useValue: { batch: deps.config.RELAY_BATCH, maxAttempts: deps.config.RELAY_MAX_ATTEMPTS, backoffSeconds: deps.config.RELAY_BACKOFF_SECONDS } },
        { provide: EVENT_SUBSCRIBERS, useValue: [
          ...(deps.workerPool ? [new NotificationsSubscriber(deps.workerPool, emailAdapter !== null, deps.logger), new LiveChangeSubscriber(deps.workerPool, metrics)] : []),
          // Case-event webhooks (M21) are queued only where the deployment switched them on.
          ...(deps.workerPool && deps.config.CASE_WEBHOOKS_ENABLED ? [new CaseWebhookSubscriber(deps.workerPool)] : []),
          ...(deps.workerPool ? [new WebhooksSubscriber(deps.workerPool)] : []),
          ...(broker ? [brokerSubscriber(broker, () => true, metrics)] : []),
          ...(deps.eventSubscribers ?? []),
        ] },
        { provide: CASE_WEBHOOK_SETTINGS, useValue: { enabled: deps.config.CASE_WEBHOOKS_ENABLED, batch: deps.config.CASE_WEBHOOKS_BATCH } },
        { provide: CASE_WEBHOOK_SENDER, useValue: deps.webhookSender ?? new HttpsWebhookSender({ timeoutMs: deps.config.CASE_WEBHOOKS_TIMEOUT_MS,
          allowInsecure: deps.config.CASE_WEBHOOKS_ALLOW_INSECURE, userAgent: 'thyron-webhooks/1.0' }) },
        CaseWebhookRunner,
        { provide: LIVE_CHANNEL, useValue: deps.liveChannel ?? new InProcessLiveChannel() },
        { provide: IDENTITY_BROKER, useValue: deps.identityBroker !== undefined ? deps.identityBroker
          : brokerFromEnv(process.env) ?? (deps.config.NODE_ENV === 'production' ? null : new SimulatedIdentityBroker()) },
        { provide: WORKPLACE_CONNECTORS, useValue: deps.workplace ?? workplaceFromEnv(process.env, deps.config.NODE_ENV === 'production') },
        { provide: PUSH_SENDER, useValue: deps.pushSender !== undefined ? deps.pushSender : pushSenderFromEnv(process.env) },
        { provide: WEBHOOK_TRANSPORT, useValue: deps.webhookTransport ?? new SafeHttpsTransport(undefined, 'THYRON-Webhooks/1') },
        { provide: INTEGRATIONS_SETTINGS, useValue: { intervalMs: deps.config.INTEGRATIONS_INTERVAL_MS, batch: deps.config.INTEGRATIONS_BATCH } },
        { provide: PARTNER_VERIFIER, useValue: deps.partnerVerifier !== undefined ? deps.partnerVerifier : partnerVerifierFromConfig(deps.config) },
        IntegrationsRunner,
        OutboxRelay,
        { provide: LIVE_SETTINGS, useValue: { pollMs: deps.config.LIVE_POLL_MS, heartbeatMs: deps.config.LIVE_HEARTBEAT_MS, maxSeconds: deps.config.LIVE_MAX_SECONDS } },
        LiveHub,
        { provide: ENRICHMENT_SETTINGS, useValue: { batch: deps.config.ENRICHMENT_BATCH, aiExtraction: deps.config.ENRICHMENT_AI_EXTRACTION,
          credibilityIntervalMs: deps.config.CREDIBILITY_INTERVAL_MS, escalationIntervalMs: deps.config.ESCALATION_INTERVAL_MS } },
        EnrichmentRunner,
        { provide: OPERATIONS_SETTINGS, useValue: { expiryIntervalMs: deps.config.AUTHORISATION_EXPIRY_INTERVAL_MS, retentionIntervalMs: deps.config.RETENTION_INTERVAL_MS,
          retentionBatch: deps.config.RETENTION_BATCH, emailIntervalMs: deps.config.NOTIFICATION_EMAIL_INTERVAL_MS } },
        OperationsRunner,
        { provide: RELIABILITY_SETTINGS, useValue: { intervalMs: deps.config.RELIABILITY_INTERVAL_MS, emailBatch: deps.config.STATUS_EMAIL_BATCH,
          statusPageEnabled: deps.config.STATUS_PAGE_ENABLED, statusPageUrl: deps.config.STATUS_PAGE_URL ?? null, publishUrl: deps.config.STATUS_PUBLISH_URL ?? null,
          publishTimeoutMs: deps.config.STATUS_PUBLISH_TIMEOUT_MS } },
        { provide: STATUS_SECRETS, useFactory: () => readStatusSecrets(process.env) },
        ReliabilityRunner,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: TenantRateLimitGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}

function collectorSettings(c: AppConfig) {
  return {
    enabled: c.COLLECTORS_ENABLED,
    batch: c.COLLECTOR_BATCH,
    policy: { allowedHosts: c.COLLECTOR_EGRESS_ALLOWED_HOSTS ?? [], userAgent: c.COLLECTOR_USER_AGENT, timeoutMs: c.COLLECTOR_TIMEOUT_MS,
      maxBytes: c.COLLECTOR_MAX_BYTES, maxRedirects: c.COLLECTOR_MAX_REDIRECTS, allowHttp: c.COLLECTOR_ALLOW_HTTP,
      allowPrivateAddresses: c.COLLECTOR_ALLOW_PRIVATE_ADDRESSES },
  };
}

/** E-mail only where the deployment configured a provider, on a process with the workers' login (which sends and records it). */
function emailFromConfig(c: AppConfig): EmailAdapter | null {
  return c.NOTIFICATION_EMAIL_PROVIDER === 'flyttmail' ? flyttmailFromConfig(c) : null;
}

/** The key service KEY_SERVICE names; none by default (customer-managed keys then cannot be enabled). */
function keyServiceFromConfig(c: AppConfig): KeyService | null {
  if (c.KEY_SERVICE === 'vault_transit') return new VaultTransitKeyService(c.KEY_SERVICE_ADDR!, c.KEY_SERVICE_TOKEN!, c.KEY_SERVICE_TRANSIT_MOUNT!);
  if (c.KEY_SERVICE === 'simulator') return new SimulatorKeyService({ presetKeys: c.KEY_SERVICE_SIMULATOR_KEYS, stateFile: c.KEY_SERVICE_SIMULATOR_STATE_FILE });
  return null;
}

function vaultFromConfig(c: AppConfig): CredentialVault {
  if (c.CREDENTIAL_VAULT === 'kv') return new KvVault(c.VAULT_ADDR!, c.VAULT_TOKEN!, c.VAULT_KV_MOUNT);
  return new MemoryVault();
}

