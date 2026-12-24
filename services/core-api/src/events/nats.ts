import { randomBytes } from 'node:crypto';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { BrokerAdapter } from './relay';

/**
 * NATS JetStream adapter for the outbox relay (M22 workstream C, review item
 * 220; choosing a broker is an owner decision, specification 20 §15.5: EVENT_BROKER=nats
 * switches it on). A small client of the NATS protocol (no dependency):
 * CONNECT, PING, HPUB with a reply inbox, and JetStream's publish
 * acknowledgement. Each event is published once per delivery with the
 * header Nats-Msg-Id set to the event id, so JetStream keeps a single copy
 * of an event the relay delivers again within the stream's duplicate window
 * (at-least-once delivery from the relay, exactly one message in the
 * stream). Consumers keep the event id they handled (events.processed_events
 * in THYRON's own subscribers), so the effect happens once.
 *
 * Credentials come from the process environment (NATS_TOKEN, or NATS_USER
 * and NATS_PASSWORD), never from the configuration object or a log.
 */
export interface NatsSettings {
  url: string;
  stream: string;
  subjectPrefix: string;
  timeoutMs: number;
  /** Create the stream if it does not exist (otherwise publishing to a missing stream fails). */
  ensureStream: boolean;
  duplicateWindowSeconds: number;
  replicas: number;
  auth?: { token?: string; user?: string; pass?: string };
  /** Client name shown by the server. */
  name?: string;
}

interface Pending { resolve: (v: { headers: string | null; payload: Buffer }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

const CRLF = '\r\n';

/** A subject token for an event type: lower-case letters, digits, _ and -; dots separate tokens. */
export function subjectFor(prefix: string, eventType: string): string {
  const tokens = eventType.split('.').map((t) => t.toLowerCase().replace(/[^a-z0-9_-]/g, '_')).filter(Boolean);
  if (tokens.length === 0) throw new Error('an event type names a subject');
  return `${prefix}.${tokens.join('.')}`;
}

export class NatsJetStreamAdapter implements BrokerAdapter {
  readonly name = 'nats';
  private socket: Socket | TLSSocket | null = null;
  private connecting: Promise<void> | null = null;
  private buf = Buffer.alloc(0);
  private readonly inbox = `_INBOX.${randomBytes(8).toString('hex')}`;
  private readonly pending = new Map<string, Pending>();
  private pongWaiters: Array<() => void> = [];
  private seq = 0;
  private streamChecked = false;
  private closed = false;

  constructor(private readonly s: NatsSettings) {
    if (!/^(nats|tls):\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(s.url)) throw new Error('NATS_URL must be nats://host:port or tls://host:port');
  }

  async publish(subject: string, envelope: Record<string, unknown>, messageId: string): Promise<void> {
    await this.ready();
    if (this.s.ensureStream && !this.streamChecked) await this.checkStream();
    const ack = await this.request(subjectFor(this.s.subjectPrefix, subject), Buffer.from(JSON.stringify(envelope)), { 'Nats-Msg-Id': messageId });
    if (ack.headers && /^NATS\/1\.0 503/.test(ack.headers)) throw new Error('nats: no JetStream stream takes this subject');
    const body = JSON.parse(ack.payload.toString('utf8') || '{}') as { stream?: string; seq?: number; duplicate?: boolean; error?: { code?: number; description?: string } };
    if (body.error) throw new Error(`nats: ${body.error.description ?? 'publish refused'} (${body.error.code ?? 'error'})`);
    if (body.stream !== this.s.stream) throw new Error(`nats: the subject is captured by stream ${body.stream ?? '(none)'}, not ${this.s.stream}`);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.fail(new Error('nats: closed'));
    this.socket?.destroy();
    this.socket = null;
  }

  /** Stream information (JetStream API), or null when the stream does not exist. */
  async streamInfo(): Promise<{ config: Record<string, unknown>; state: { messages: number } } | null> {
    await this.ready();
    const r = JSON.parse((await this.request(`$JS.API.STREAM.INFO.${this.s.stream}`, Buffer.alloc(0))).payload.toString('utf8')) as
      { error?: { code?: number; err_code?: number; description?: string }; config?: Record<string, unknown>; state?: { messages: number } };
    if (r.error?.code === 404) return null;
    if (r.error) throw new Error(`nats: ${r.error.description ?? 'stream information refused'}`);
    return { config: r.config ?? {}, state: r.state ?? { messages: 0 } };
  }

  private async checkStream() {
    if (await this.streamInfo() === null) {
      const cfg = { name: this.s.stream, subjects: [`${this.s.subjectPrefix}.>`], retention: 'limits', storage: 'file', num_replicas: this.s.replicas,
        duplicate_window: this.s.duplicateWindowSeconds * 1e9, discard: 'old' };
      const r = JSON.parse((await this.request(`$JS.API.STREAM.CREATE.${this.s.stream}`, Buffer.from(JSON.stringify(cfg)))).payload.toString('utf8')) as
        { error?: { description?: string } };
      if (r.error) throw new Error(`nats: the stream could not be created: ${r.error.description ?? 'refused'}`);
    }
    this.streamChecked = true;
  }

  // ------------------------------------------------------------------ protocol
  private ready(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('nats: closed'));
    if (this.socket && !this.socket.destroyed && !this.connecting) return Promise.resolve();
    this.connecting ??= this.open().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private open(): Promise<void> {
    const u = new URL(this.s.url.replace(/^tls:/, 'https:').replace(/^nats:/, 'http:'));
    const host = u.hostname;
    const port = Number(u.port || 4222);
    const wantTls = this.s.url.startsWith('tls://');
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('nats: connection timed out')); }, this.s.timeoutMs);
      let sock: Socket | TLSSocket = netConnect({ host, port });
      let phase: 'info' | 'pong' | 'open' = 'info';
      let pre = Buffer.alloc(0);
      const failOpen = (e: Error) => { clearTimeout(timer); sock.destroy(); reject(e); };
      const onInfo = (chunk: Buffer) => {
        pre = Buffer.concat([pre, chunk]);
        const i = pre.indexOf(CRLF);
        if (i < 0) return;
        const line = pre.subarray(0, i).toString('utf8');
        sock.off('data', onInfo);
        if (!line.startsWith('INFO ')) return failOpen(new Error('nats: not a NATS server'));
        let info: { tls_required?: boolean; headers?: boolean; jetstream?: boolean };
        try { info = JSON.parse(line.slice(5)); } catch { return failOpen(new Error('nats: unreadable server information')); }
        if (info.headers === false) return failOpen(new Error('nats: the server does not support headers'));
        if (!wantTls && info.tls_required) return failOpen(new Error('nats: the server requires TLS: use a tls:// URL'));
        const start = () => {
          this.socket = sock;
          sock.unref();
          this.buf = Buffer.alloc(0);
          sock.on('data', (d: Buffer) => this.onData(d));
          sock.on('close', () => { if (this.socket === sock) { this.socket = null; this.fail(new Error('nats: connection closed')); } });
          sock.on('error', () => undefined);
          const a = this.s.auth ?? {};
          const connect = { verbose: false, pedantic: false, tls_required: wantTls, name: this.s.name ?? 'thyron-outbox-relay', lang: 'node', version: '1',
            protocol: 1, headers: true, no_responders: true, ...(a.token ? { auth_token: a.token } : {}), ...(a.user ? { user: a.user, pass: a.pass ?? '' } : {}) };
          phase = 'pong';
          this.pongWaiters.push(() => { phase = 'open'; clearTimeout(timer); resolve(); });
          sock.write(`CONNECT ${JSON.stringify(connect)}${CRLF}PING${CRLF}SUB ${this.inbox}.* 1${CRLF}`);
        };
        if (wantTls) {
          const plain = sock as Socket;
          const secure = tlsConnect({ socket: plain, servername: host });
          secure.once('secureConnect', () => { sock = secure; start(); });
          secure.once('error', (e) => failOpen(new Error(`nats: TLS failed: ${e.message}`)));
          sock = secure;
        } else {
          start();
        }
      };
      sock.on('data', onInfo);
      sock.once('error', (e) => { if (phase !== 'open') failOpen(new Error(`nats: ${e.message}`)); });
      sock.unref();
    });
  }

  private request(subject: string, payload: Buffer, headers?: Record<string, string>): Promise<{ headers: string | null; payload: Buffer }> {
    const sock = this.socket;
    if (!sock) return Promise.reject(new Error('nats: not connected'));
    const token = String(++this.seq);
    const reply = `${this.inbox}.${token}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(token); reject(new Error('nats: no acknowledgement in time')); }, this.s.timeoutMs);
      this.pending.set(token, { resolve, reject, timer });
      if (headers) {
        const h = `NATS/1.0${CRLF}${Object.entries(headers).map(([k, v]) => `${k}: ${v.replace(/[\r\n]/g, '')}${CRLF}`).join('')}${CRLF}`;
        const hb = Buffer.from(h, 'utf8');
        sock.write(Buffer.concat([Buffer.from(`HPUB ${subject} ${reply} ${hb.length} ${hb.length + payload.length}${CRLF}`), hb, payload, Buffer.from(CRLF)]));
      } else {
        sock.write(Buffer.concat([Buffer.from(`PUB ${subject} ${reply} ${payload.length}${CRLF}`), payload, Buffer.from(CRLF)]));
      }
    });
  }

  private onData(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const i = this.buf.indexOf(CRLF);
      if (i < 0) return;
      const line = this.buf.subarray(0, i).toString('utf8');
      if (line.startsWith('MSG ') || line.startsWith('HMSG ')) {
        const parts = line.split(' ');
        const isH = parts[0] === 'HMSG';
        const total = Number(parts[parts.length - 1]);
        const hdrLen = isH ? Number(parts[parts.length - 2]) : 0;
        if (this.buf.length < i + 2 + total + 2) return;
        const body = this.buf.subarray(i + 2, i + 2 + total);
        this.buf = this.buf.subarray(i + 2 + total + 2);
        const subject = parts[1]!;
        const token = subject.slice(this.inbox.length + 1);
        const p = this.pending.get(token);
        if (p) {
          this.pending.delete(token);
          clearTimeout(p.timer);
          p.resolve({ headers: isH ? body.subarray(0, hdrLen).toString('utf8') : null, payload: Buffer.from(body.subarray(hdrLen)) });
        }
        continue;
      }
      this.buf = this.buf.subarray(i + 2);
      if (line === 'PING') this.socket?.write(`PONG${CRLF}`);
      else if (line === 'PONG') this.pongWaiters.shift()?.();
      else if (line.startsWith('-ERR')) {
        const e = new Error(`nats: ${line.slice(5).replace(/'/g, '').trim() || 'error'}`);
        this.fail(e);
        this.socket?.destroy();
      }
      // INFO updates and +OK need no answer.
    }
  }

  private fail(e: Error) {
    for (const [k, p] of this.pending) { clearTimeout(p.timer); p.reject(e); this.pending.delete(k); }
  }
}

/** The adapter the configuration names, or null (EVENT_BROKER=none, the default: in-process delivery only). */
export function brokerFromConfig(c: { EVENT_BROKER: 'none' | 'nats'; NATS_URL?: string; NATS_STREAM: string; NATS_SUBJECT_PREFIX: string; NATS_TIMEOUT_MS: number;
  NATS_ENSURE_STREAM: boolean; NATS_DUPLICATE_WINDOW_SECONDS: number; NATS_STREAM_REPLICAS: number }, env: NodeJS.ProcessEnv): NatsJetStreamAdapter | null {
  if (c.EVENT_BROKER !== 'nats' || !c.NATS_URL) return null;
  return new NatsJetStreamAdapter({ url: c.NATS_URL, stream: c.NATS_STREAM, subjectPrefix: c.NATS_SUBJECT_PREFIX, timeoutMs: c.NATS_TIMEOUT_MS,
    ensureStream: c.NATS_ENSURE_STREAM, duplicateWindowSeconds: c.NATS_DUPLICATE_WINDOW_SECONDS, replicas: c.NATS_STREAM_REPLICAS,
    auth: { token: env.NATS_TOKEN || undefined, user: env.NATS_USER || undefined, pass: env.NATS_PASSWORD || undefined } });
}
