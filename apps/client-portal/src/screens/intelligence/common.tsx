import { useI18n } from '@thyron/ui';
import { useCallback, useState } from 'react';
import { useLocation } from 'react-router';
import { AppLink } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import type { OperationId } from '../../generated/operation-rules.js';

/**
 * The parts of the intelligence workspace (specification 19), each shown to
 * the members whose roles may read what it shows. The API still decides on
 * every call, under row-level security.
 */
export const INTEL_PARTS: readonly { href: string; key: string; op: OperationId }[] = [
  { href: '/intelligence/alerts', key: 'app.intel.nav.alerts', op: 'listAlerts' },
  { href: '/intelligence/threats', key: 'app.intel.nav.threats', op: 'listThreatIndicators' },
  { href: '/intelligence/observations', key: 'app.intel.nav.observations', op: 'getObservationSummary' },
  { href: '/intelligence/narratives', key: 'app.intel.nav.narratives', op: 'listNarratives' },
  { href: '/intelligence/watchlists', key: 'app.intel.nav.watchlists', op: 'listWatchlists' },
  { href: '/intelligence/on-call', key: 'app.intel.nav.onCall', op: 'listOnCallSchedules' },
  { href: '/intelligence/cases', key: 'app.intel.nav.cases', op: 'listCases' },
  { href: '/intelligence/tasks', key: 'app.intel.nav.tasks', op: 'listCollectionTasks' },
  { href: '/intelligence/sources', key: 'app.intel.nav.sources', op: 'listSources' },
  { href: '/intelligence/authorisations', key: 'app.intel.nav.authorisations', op: 'listLegalAuthorisations' },
  { href: '/intelligence/oversight', key: 'app.intel.nav.oversight', op: 'getObservationSummary' },
  { href: '/intelligence/settings', key: 'app.intel.nav.settings', op: 'listIntelligenceFeatures' },
];

/** The operations that open the intelligence section of the main navigation. */
export const INTEL_OPS: readonly OperationId[] = [...new Set(INTEL_PARTS.map((p) => p.op))];

/** The sub-navigation of the intelligence workspace (a list of links, the current one marked). */
export function IntelNav() {
  const { t } = useI18n();
  const { can, me } = useSession();
  const { pathname } = useLocation();
  const parts = INTEL_PARTS.filter((p) => can(p.op) && (p.href !== '/intelligence/oversight' || oversightRole(me.roles)));
  return (
    <nav aria-label={t('app.intel.nav.label')} className="cp-subnav">
      <ul>
        {parts.map((p) => (
          <li key={p.href}><AppLink to={p.href} aria-current={pathname.startsWith(p.href) ? 'page' : undefined}>{t(p.key)}</AppLink></li>
        ))}
      </ul>
    </nav>
  );
}

/** Oversight (read-only) is for the auditor and the compliance officer. */
export function oversightRole(roles: readonly string[]): boolean {
  return roles.includes('auditor') || roles.includes('compliance_officer');
}

/** A change that runs one API call: busy while it runs, its problem kept for the form. */
export function useAction(): { busy: boolean; error: unknown; setError: (e: unknown) => void; run: (fn: () => Promise<void>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); setBusy(false); return true; } catch (e) { setError(e); setBusy(false); return false; }
  }, []);
  return { busy, error, setError, run };
}

/** A local date and time (from a datetime-local field) as an ISO instant, or undefined when empty. */
export function instant(local: string): string | undefined {
  if (!local) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Lines or commas of a text field as a list of trimmed, non-empty terms. */
export function terms(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];
}

/** Downloads JSON the API returned as a file (a STIX bundle, a court export): the bytes are what the API sent. */
export function downloadJson(name: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The SHA-256 of a file's bytes, in hex, computed in the browser (the server re-computes it and refuses a mismatch). */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
