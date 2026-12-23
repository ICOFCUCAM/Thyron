import type { PoolClient } from 'pg';
import { emitEvent } from '../events/outbox';

export interface ThreatRuleHit { indicatorId: string; alertId: string | null; ruleCode: string; newIndicator: boolean }

/**
 * The rule round for one new observation (migration 0037), in the worker's
 * transaction and tenant context: the workspace's active detection rules
 * are evaluated against the item's own text (handed to the database, never
 * stored), indicators and sightings are kept, and an alert is raised when
 * an indicator crosses its rule's volume threshold. Each alert is announced
 * (`intelligence.alert.raised`). The text is data: it is matched, never
 * followed (I-014).
 */
export async function evaluateThreatRules(c: PoolClient, tenantId: string, workspaceId: string, observationId: string, text: string | null,
                                          actorId: string): Promise<ThreatRuleHit[]> {
  const rows = (await c.query('SELECT * FROM intelligence.evaluate_threat_rules($1, $2)', [observationId, text])).rows as
    { indicator_id: string; alert_id: string | null; rule_code: string; new_indicator: boolean }[];
  for (const r of rows) {
    if (r.new_indicator) {
      await emitEvent(c, { tenantId, workspaceId, eventType: 'intelligence.threat_indicator.detected', aggregateType: 'threat_indicator', aggregateId: r.indicator_id,
        actorType: 'service', actorId, payload: { indicator_id: r.indicator_id, rule_code: r.rule_code, observation_id: observationId } });
    }
    if (!r.alert_id) continue;
    const a = (await c.query('SELECT module_code, severity, generated_by FROM intelligence.alerts WHERE id = $1', [r.alert_id])).rows[0];
    await emitEvent(c, { tenantId, workspaceId, eventType: 'intelligence.alert.raised', aggregateType: 'intelligence_alert', aggregateId: r.alert_id,
      actorType: 'service', actorId, payload: { alert_id: r.alert_id, module_code: a.module_code, severity: a.severity, generated_by: a.generated_by,
        rule_code: r.rule_code, indicator_id: r.indicator_id } });
  }
  return rows.map((r) => ({ indicatorId: r.indicator_id, alertId: r.alert_id, ruleCode: r.rule_code, newIndicator: r.new_indicator }));
}
