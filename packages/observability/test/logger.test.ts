import { Writable } from 'node:stream';
import { createLogger, normaliseRequestId, scrubString, startTracing } from '../src';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
  return { lines, stream, text: () => lines.join('') };
}

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJpZHB8YXV0aG9yIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';

describe('logger redaction (S-006)', () => {
  it('removes authorization and cookie headers', () => {
    const c = capture();
    const log = createLogger({ service: 'test', destination: c.stream });
    log.info({ req: { headers: { authorization: `Bearer ${JWT}`, cookie: 'sid=abc123' } } }, 'request');
    expect(c.text()).not.toContain(JWT);
    expect(c.text()).not.toContain('abc123');
    expect(c.text()).toContain('[REDACTED]');
  });

  it('removes credential fields at any depth', () => {
    const c = capture();
    const log = createLogger({ service: 'test', destination: c.stream });
    log.info({ a: { b: { c: { password: 'hunter2', client_secret: 's3cr3t-value', apiKey: 'k-123456' } } } }, 'nested');
    for (const s of ['hunter2', 's3cr3t-value', 'k-123456']) expect(c.text()).not.toContain(s);
  });

  it('scrubs tokens inside messages and errors', () => {
    const c = capture();
    const log = createLogger({ service: 'test', destination: c.stream });
    log.warn(`verification failed for Bearer ${JWT}`);
    log.error({ err: new Error(`bad token ${JWT}`) }, 'oops');
    log.info({ url: 'postgres://svc:pa55word@db:5432/thyron' }, 'connecting');
    expect(c.text()).not.toContain(JWT);
    expect(c.text()).not.toContain('pa55word');
  });

  it('keeps ordinary fields and adds the service name', () => {
    const c = capture();
    const log = createLogger({ service: 'core-api', destination: c.stream });
    log.info({ request_id: 'req_1234567890', status: 200 }, 'done');
    const line = JSON.parse(c.lines[0]!);
    expect(line).toMatchObject({ service: 'core-api', request_id: 'req_1234567890', status: 200, level: 'info', msg: 'done' });
  });
});

describe('scrubString', () => {
  it.each([
    ['token=abcdef123', 'token=[REDACTED]'],
    ['Basic dXNlcjpwYXNz', 'Basic [REDACTED]'],
    ['nothing secret here', 'nothing secret here'],
  ])('%s', (input, expected) => expect(scrubString(input)).toBe(expected));
});

describe('normaliseRequestId', () => {
  it('keeps a safe caller id', () => expect(normaliseRequestId('abc-12345678')).toBe('abc-12345678'));
  it('replaces unsafe or missing ids', () => {
    expect(normaliseRequestId('bad id\nwith newline')).toMatch(/^req_[0-9a-f]{32}$/);
    expect(normaliseRequestId(undefined)).toMatch(/^req_/);
    expect(normaliseRequestId('x'.repeat(500))).toMatch(/^req_/);
  });
});

describe('tracing', () => {
  it('stays off without an exporter endpoint', () => expect(startTracing('test', {})).toBeNull());
});
