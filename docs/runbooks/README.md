# THYRON operations runbooks

One runbook per production alert in `infra/monitoring/rules`, plus the
launch-day checklist and the rollback procedure. Each alert's `runbook_url`
annotation points here; `infra/monitoring/check_monitoring.py` checks that
every alert has a runbook with the required sections (symptom, impact,
severity, immediate actions, diagnosis, escalation, recovery,
post-incident) and that every runbook belongs to an alert.

Severities, response times, roles and customer notification follow
specification 23 §4 and §5. All times are UTC; no runbook assumes a country,
region or time zone. The alert's labels (`deployment_id`, `region`,
`national_environment`) say where to act.

- [Launch-day checklist](launch-day-checklist.md)
- [Rolling back a release](rollback.md) (migrations are forward-only)
- [Operating THYRON on Contabo](contabo/README.md) (M19): database failover,
  backups and point-in-time recovery, cluster upgrades, server replacement
- Security incident and account compromise: specification 23 §6

| Runbook | Alert | ID | Severity | Team |
|---|---|---|---|---|
| [API error budget burning fast](api-error-budget-fast-burn.md) | `ThyronApiErrorBudgetFastBurn` | ALR-01 | SEV2 | platform-on-call |
| [API error budget burning steadily](api-error-budget-slow-burn.md) | `ThyronApiErrorBudgetSlowBurn` | ALR-01 | SEV3 | platform-on-call |
| [API availability below objective over the last hour](api-availability-below-target.md) | `ThyronApiAvailabilityBelowTarget` | ALR-01 | SEV2 | platform-on-call |
| [API availability below 95%](api-availability-critical.md) | `ThyronApiAvailabilityCritical` | ALR-01 | SEV1 | platform-on-call |
| [API unreachable from the synthetic probes](api-probe-failing.md) | `ThyronApiProbeFailing` | ALR-01 | SEV1 | platform-on-call |
| [API latency above twice the target](api-latency-high.md) | `ThyronApiLatencyHigh` | ALR-02 | SEV3 | platform-on-call |
| [Publishing jobs start late](publishing-queue-delay-high.md) | `ThyronPublishingQueueDelayHigh` | ALR-03 | SEV2 | platform-on-call |
| [Publishing jobs failing](publishing-failure-rate-high.md) | `ThyronPublishingFailureRateHigh` | THY-MON-01 | SEV3 | platform-on-call |
| [A publication was posted twice](publishing-duplicate-publication.md) | `ThyronPublishingDuplicatePublication` | THY-MON-02 | SEV2 | platform-on-call |
| [Publishing jobs with an unknown result](publishing-ambiguous-unresolved.md) | `ThyronPublishingAmbiguousUnresolved` | THY-MON-03 | SEV3 | platform-on-call |
| [Unusual publishing volume for a tenant](publishing-volume-anomaly.md) | `ThyronPublishingVolumeAnomaly` | ALR-08 | SEV2 | security-on-call |
| [Platform connector errors](connector-error-rate-high.md) | `ThyronConnectorErrorRateHigh` | ALR-10 | SEV3 | integration |
| [Platform authorisations expiring](account-tokens-expiring.md) | `ThyronAccountTokensExpiring` | ALR-11 | Notice | customer-notice |
| [Queue larger than twice the worker count](queue-depth-high.md) | `ThyronQueueDepthHigh` | THY-MON-04 | SEV3 | platform-on-call |
| [Oldest item in a queue too old](queue-oldest-item-age-high.md) | `ThyronQueueOldestItemAgeHigh` | THY-MON-05 | SEV3 | platform-on-call |
| [Events moved to the dead-letter stream](dead-letter-messages.md) | `ThyronDeadLetterMessages` | ALR-04 | SEV3 | platform-on-call |
| [Worker lease expired](worker-lease-expired.md) | `ThyronWorkerLeaseExpired` | THY-MON-06 | SEV3 | platform-on-call |
| [Outbox relay behind](outbox-relay-lag-high.md) | `ThyronOutboxRelayLagHigh` | THY-MON-07 | SEV3 | platform-on-call |
| [Audit hash-chain verification failed](audit-chain-broken.md) | `ThyronAuditChainBroken` | ALR-05 | SEV2 | security-on-call |
| [Daily audit-chain verification not run](audit-chain-verification-overdue.md) | `ThyronAuditChainVerificationOverdue` | THY-MON-08 | SEV3 | security-on-call |
| [Evidence custody integrity failure](custody-integrity-failure.md) | `ThyronCustodyIntegrityFailure` | THY-MON-09 | SEV2 | security-on-call |
| [Unsigned or unattested image refused](unsigned-image-refused.md) | `ThyronUnsignedImageRefused` | THY-MON-28 | SEV2 | security-on-call |
| [Row-level security errors above baseline](rls-denials-above-baseline.md) | `ThyronRlsDenialsAboveBaseline` | ALR-06 | SEV2 | security-on-call |
| [Secret pattern found in logs](secret-in-logs.md) | `ThyronSecretInLogs` | ALR-07 | SEV2 | security-on-call |
| [Collection above an authorisation's volume threshold](collection-above-authorisation.md) | `ThyronCollectionAboveAuthorisation` | ALR-09 | SEV2 | compliance |
| [Database replication lag](database-replication-lag-high.md) | `ThyronDatabaseReplicationLagHigh` | ALR-12 | SEV2 | platform-on-call |
| [Backup failed](backup-failed.md) | `ThyronBackupFailed` | ALR-13 | SEV2 | platform-on-call |
| [Latest backup too old for the RPO](backup-too-old.md) | `ThyronBackupTooOld` | THY-MON-10 | SEV2 | platform-on-call |
| [Restore check failed or overdue](restore-check-failed.md) | `ThyronRestoreCheckFailed` | THY-MON-11 | SEV2 | platform-on-call |
| [Data found outside the registered locations](residency-data-location.md) | `ThyronResidencyDataLocation` | THY-MON-12 | SEV2 | compliance |
| [AI requests processed outside the registered AI locations](residency-ai-processing.md) | `ThyronResidencyAiProcessing` | THY-MON-13 | SEV2 | compliance |
| [Certificate expiring within 14 days](certificate-expiring-soon.md) | `ThyronCertificateExpiringSoon` | ALR-14 | SEV3 | platform-team |
| [Deployment not reporting health](deployment-heartbeat-stale.md) | `ThyronDeploymentHeartbeatStale` | THY-MON-14 | SEV2 | platform-on-call |
| [Hybrid link client certificate expiring](hybrid-link-certificate-expiring.md) | `ThyronHybridLinkCertificateExpiring` | THY-MON-21 | SEV3 | platform-team |
| [Hybrid link CRL expiring](hybrid-link-crl-expiring.md) | `ThyronHybridLinkCrlExpiring` | THY-MON-19 | SEV2 | platform-on-call |
| [Hybrid deployment reports a location outside its registration](hybrid-location-drift.md) | `ThyronHybridLocationDrift` | THY-MON-20 | SEV2 | compliance |
| [Tenant AI spend above 90% of budget](ai-spend-near-budget.md) | `ThyronAiSpendNearBudget` | ALR-15 | Notice | customer-notice |
| [Licence in its grace period](licence-in-grace.md) | `ThyronLicenceInGrace` | THY-MON-15 | Notice | commercial |
| [Licence term ending within 90 days](licence-approaching-end.md) | `ThyronLicenceApproachingEnd` | THY-MON-16 | Notice | commercial |
| [Licence grace period ending within 7 days](licence-grace-ending.md) | `ThyronLicenceGraceEnding` | THY-MON-17 | SEV3 | commercial |
| [Customer data export overdue](data-export-overdue.md) | `ThyronDataExportOverdue` | THY-MON-18 | SEV2 | platform-on-call |
| [Global control plane lost a region](control-plane-region-down.md) | `ThyronControlPlaneRegionDown` | THY-MON-22 | SEV2 | platform-on-call |
| [Tenants stored outside their home region](tenant-data-outside-home-region.md) | `ThyronTenantDataOutsideHomeRegion` | THY-MON-23 | SEV2 | compliance |
| [Customer requests refused for the wrong region](residency-refusals.md) | `ThyronResidencyRefusals` | THY-MON-24 | SEV3 | platform-on-call |
| [Worker autoscaler blind or at its maximum](worker-autoscaling-impaired.md) | `ThyronWorkerAutoscalingImpaired` | THY-MON-25 | SEV3 | platform-on-call |
| [Partner certifications expiring or overdue](partner-certifications-expiring.md) | `ThyronPartnerCertificationsExpiring` | THY-MON-26 | Notice | commercial |
| [Partner support arrangement without certified cover](partner-arrangement-cover-lapsed.md) | `ThyronPartnerArrangementCoverLapsed` | THY-MON-27 | SEV3 | commercial |
| [Edge origin failing its health check](edge-origin-unhealthy.md) | `ThyronEdgeOriginUnhealthy` | THY-MON-29 | SEV2 | platform-on-call |
| [Control plane without exactly one database writer](control-plane-writer-not-single.md) | `ThyronControlPlaneWriterNotSingle` | THY-MON-30 | SEV2 | platform-on-call |
| [External metrics API unavailable](metrics-adapter-unavailable.md) | `ThyronMetricsAdapterUnavailable` | THY-MON-31 | SEV3 | platform-on-call |
| [Public-information collector failing](collector-failing.md) | `ThyronCollectorFailing` | THY-MON-34 | SEV3 | integration |
| [Public-information collection refused](collector-source-refusing.md) | `ThyronCollectorSourceRefusing` | THY-MON-35 | Notice | compliance |
| [Perpetual licence maintenance ending within 90 days](licence-maintenance-ending.md) | `ThyronLicenceMaintenanceEnding` | THY-MON-40 | Notice | commercial |
| [Contract-lifecycle check not running](commercial-lifecycle-check-stale.md) | `ThyronCommercialLifecycleCheckStale` | THY-MON-41 | SEV3 | commercial |
| [Notification e-mails given up](notification-email-failing.md) | `ThyronNotificationEmailFailing` | THY-MON-45 | Notice | platform-on-call |
| [Retention round or authorisation expiry check not completing](scheduled-job-stale.md) | `ThyronScheduledJobStale` | THY-MON-46 | SEV3 | platform-on-call |
| [Dead letters left unresolved for a day](dead-letters-unresolved.md) | `ThyronDeadLettersUnresolved` | THY-MON-47 | SEV3 | platform-on-call |
| [AI provider failing, tasks moving to a fallback](ai-provider-failing.md) | `ThyronAiProviderFailing` | THY-MON-48 | Notice | platform-on-call |
| [AI tasks failing: no permitted provider could serve them](ai-providers-unavailable.md) | `ThyronAiProvidersUnavailable` | THY-MON-49 | SEV3 | platform-on-call |
| [Live intelligence updates falling behind](live-stream-behind.md) | `ThyronLiveStreamBehind` | THY-MON-50 | Notice | platform-on-call |
| [Intelligence enrichment failing](intelligence-enrichment-failing.md) | `ThyronIntelligenceEnrichmentFailing` | THY-MON-51 | SEV3 | platform-on-call |
| [A workspace's AI budget is used up for the month](ai-budget-exhausted.md) | `ThyronAiBudgetExhausted` | THY-MON-56 | Notice | customer-notice |
| [An AI prompt version failed its evaluation: release blocked](ai-evaluation-release-blocked.md) | `ThyronAiEvaluationReleaseBlocked` | THY-MON-57 | SEV3 | platform-team |
| [Forensic web-capture worker failing](web-capture-worker-failing.md) | `ThyronWebCaptureWorkerFailing` | THY-MON-52 | SEV3 | platform-on-call |
| [Evidence hash verification failing](evidence-verification-failing.md) | `ThyronEvidenceVerificationFailing` | THY-MON-53 | SEV3 | security-on-call |
| [Media processing stuck](media-processing-stuck.md) | `ThyronMediaProcessingStuck` | THY-MON-54 | SEV3 | platform-on-call |
| [Platform token refresh failing](token-refresh-failing.md) | `ThyronTokenRefreshFailing` | THY-MON-55 | SEV3 | platform-on-call |
| [Webhook deliveries falling behind](webhook-backlog.md) | `ThyronWebhookBacklog` | THY-MON-58 | SEV3 | platform-on-call |
| [Single sign-on or SCIM changes failing](identity-federation-failing.md) | `ThyronIdentityFederationFailing` | THY-MON-59 | SEV3 | platform-on-call |
| [Many sessions revoked or sign-ins stepped up](sign-in-risk-spike.md) | `ThyronSignInRiskSpike` | THY-MON-60 | SEV3 | security-on-call |
| [Customer audit-chain exports failing their check](audit-chain-export-failing.md) | `ThyronAuditChainExportFailing` | THY-MON-61 | SEV3 | security-on-call |
| [Key service of customer-managed keys not answering](key-service-unreachable.md) | `ThyronKeyServiceUnreachable` | THY-MON-62 | SEV2 | platform-on-call |
| [Control evidence stale](control-evidence-stale.md) | `ThyronControlEvidenceStale` | THY-MON-63 | SEV3 | compliance |
| [Pages load slowly for real visitors](page-load-above-budget.md) | `ThyronPageLoadAboveBudget` | THY-MON-64 | Notice | platform-on-call |
| [Outbox events reach the message broker late](broker-publish-lag.md) | `ThyronBrokerPublishLag` | THY-MON-65 | SEV3 | platform-on-call |
| [Synthetic journey failing or not running](synthetic-journey-failing.md) | `ThyronSyntheticJourneyFailing` | THY-MON-66 | SEV2 | platform-on-call |
| [Failover test failing or overdue](failover-test-failing.md) | `ThyronFailoverTestFailing` | THY-MON-67 | SEV3 | platform-on-call |
| [Invoices could not be generated](invoice-generation-failing.md) | `ThyronInvoiceGenerationFailing` | THY-MON-68 | SEV3 | commercial |
| [Training sandbox resets failing](sandbox-reset-failing.md) | `ThyronSandboxResetFailing` | THY-MON-69 | SEV3 | platform-on-call |
