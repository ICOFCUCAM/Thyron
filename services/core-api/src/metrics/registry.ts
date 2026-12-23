/**
 * A small Prometheus registry (M15): counters and gauges with labels,
 * rendered in the text exposition format (version 0.0.4). Enough for the
 * series the autoscaler and the residency alerts read; no dependency.
 *
 * Label values come from code and configuration (queue names, region codes,
 * ISO country codes), never from a request or a tenant's content. The
 * deployment labels (deployment_id, region, deployment_mode) are added by
 * the collector, as infra/monitoring/METRICS.md requires.
 */
export const METRICS = Symbol('METRICS');

type Labels = Record<string, string>;

interface Family { name: string; help: string; type: 'counter' | 'gauge'; series: Map<string, { labels: Labels; value: number }> }

const NAME = /^[a-z_][a-z0-9_]*$/;

function key(labels: Labels): string {
  return Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join('\u0000');
}

function escape(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function format(n: number): string {
  if (Number.isNaN(n)) return 'NaN';
  if (n === Infinity) return '+Inf';
  if (n === -Infinity) return '-Inf';
  return String(n);
}

export class MetricsRegistry {
  private readonly families = new Map<string, Family>();

  private family(name: string, help: string, type: Family['type']): Family {
    if (!NAME.test(name)) throw new Error(`invalid metric name ${name}`);
    let f = this.families.get(name);
    if (!f) {
      f = { name, help, type, series: new Map() };
      this.families.set(name, f);
    } else if (f.type !== type) {
      throw new Error(`metric ${name} is a ${f.type}`);
    }
    return f;
  }

  private series(f: Family, labels: Labels) {
    for (const k of Object.keys(labels)) if (!NAME.test(k)) throw new Error(`invalid label name ${k}`);
    const k = key(labels);
    let s = f.series.get(k);
    if (!s) {
      s = { labels: { ...labels }, value: 0 };
      f.series.set(k, s);
    }
    return s;
  }

  counter(name: string, help: string, labels: Labels = {}) {
    const s = this.series(this.family(name, help, 'counter'), labels);
    return { inc: (by = 1) => { if (by < 0) throw new Error('a counter only goes up'); s.value += by; }, get: () => s.value };
  }

  gauge(name: string, help: string, labels: Labels = {}) {
    const s = this.series(this.family(name, help, 'gauge'), labels);
    return { set: (v: number) => { s.value = v; }, get: () => s.value };
  }

  /** Replaces every series of a gauge at once (a sample that no longer lists a series removes it). */
  replaceGauge(name: string, help: string, values: { labels: Labels; value: number }[]) {
    const f = this.family(name, help, 'gauge');
    f.series.clear();
    for (const v of values) this.series(f, v.labels).value = v.value;
  }

  render(): string {
    const out: string[] = [];
    for (const f of [...this.families.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      out.push(`# HELP ${f.name} ${f.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`, `# TYPE ${f.name} ${f.type}`);
      for (const s of f.series.values()) {
        const ls = Object.keys(s.labels).sort().map((k) => `${k}="${escape(s.labels[k]!)}"`).join(',');
        out.push(`${f.name}${ls ? `{${ls}}` : ''} ${format(s.value)}`);
      }
    }
    return `${out.join('\n')}\n`;
  }
}
