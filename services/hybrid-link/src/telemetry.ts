import { promises as fs } from 'node:fs';

/**
 * Metrics in the Prometheus text format (infra/monitoring/METRICS.md, "Hybrid
 * link"), audit records and the per-deployment rate limit. Label values are
 * deployment codes, operation names and enumerations only.
 */

type Labels = Record<string, string>;

const key = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

class Family {
  readonly values = new Map<string, { labels: Labels; value: number }>();
  constructor(readonly name: string, readonly type: 'counter' | 'gauge', readonly help: string) {}
  inc(labels: Labels, by = 1) {
    const k = key(labels);
    const cur = this.values.get(k);
    this.values.set(k, { labels, value: (cur?.value ?? 0) + by });
  }
  set(labels: Labels, value: number) {
    this.values.set(key(labels), { labels, value });
  }
  /** Removes every series whose labels include the given ones (for info-style gauges that change value). */
  clear(match: Labels) {
    for (const [k, v] of this.values) if (Object.entries(match).every(([mk, mv]) => v.labels[mk] === mv)) this.values.delete(k);
  }
  get(labels: Labels): number | undefined {
    return this.values.get(key(labels))?.value;
  }
}

export class Metrics {
  private readonly families = new Map<string, Family>();
  counter(name: string, help: string) {
    return this.family(name, 'counter', help);
  }
  gauge(name: string, help: string) {
    return this.family(name, 'gauge', help);
  }
  private family(name: string, type: 'counter' | 'gauge', help: string) {
    let f = this.families.get(name);
    if (!f) {
      f = new Family(name, type, help);
      this.families.set(name, f);
    }
    return f;
  }
  render(): string {
    const out: string[] = [];
    for (const f of this.families.values()) {
      out.push(`# HELP ${f.name} ${f.help}`, `# TYPE ${f.name} ${f.type}`);
      for (const { labels, value } of f.values.values()) {
        const l = Object.entries(labels).map(([k, v]) => `${k}="${escape(v)}"`).join(',');
        out.push(`${f.name}${l ? `{${l}}` : ''} ${Number.isFinite(value) ? value : 0}`);
      }
    }
    return out.join('\n') + '\n';
  }
}

/** One audit record per request: who, what, when and the outcome. Never a body, a header value or a certificate. */
export interface AuditRecord {
  type: 'hybrid_link.audit';
  at: string;
  request_id: string;
  /** Deployment code from the certificate, or null when the client was not identified. */
  deployment: string | null;
  certificate_serial: string | null;
  operation: string;
  method: string;
  /** For release files: the version (never a query string). */
  target: string | null;
  outcome: string;
  status: number;
  bytes_out: number;
}

export type AuditSink = (r: AuditRecord) => void;

/** JSON lines to a file (append) or to standard output. */
export function auditSink(file?: string): AuditSink {
  if (!file) return (r) => process.stdout.write(JSON.stringify(r) + '\n');
  return (r) => {
    fs.appendFile(file, JSON.stringify(r) + '\n', { mode: 0o640 }).catch((e) => process.stderr.write(JSON.stringify({ level: 'error', msg: 'audit write failed', error: (e as Error).message }) + '\n'));
  };
}

/** Token bucket per deployment: `burst` requests at once, refilled at `perMinute` a minute. */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly perMinute: number, private readonly burst: number, private readonly now: () => number = Date.now) {
    if (!(perMinute > 0) || !(burst >= 1)) throw new Error('rate limit must be positive');
  }
  /** Returns 0 when allowed, else the seconds to wait. */
  take(id: string): number {
    const t = this.now();
    const b = this.buckets.get(id) ?? { tokens: this.burst, at: t };
    b.tokens = Math.min(this.burst, b.tokens + ((t - b.at) / 60_000) * this.perMinute);
    b.at = t;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      this.buckets.set(id, b);
      return 0;
    }
    this.buckets.set(id, b);
    return Math.max(1, Math.ceil(((1 - b.tokens) * 60) / this.perMinute));
  }
}

export function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, string | number | boolean | null> = {}) {
  process.stderr.write(JSON.stringify({ time: new Date().toISOString(), level, service: 'hybrid-link', msg, ...fields }) + '\n');
}
