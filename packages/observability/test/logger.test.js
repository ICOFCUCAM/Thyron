"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_stream_1 = require("node:stream");
const src_1 = require("../src");
function capture() {
    const lines = [];
    const stream = new node_stream_1.Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
    return { lines, stream, text: () => lines.join('') };
}
const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJpZHB8YXV0aG9yIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
describe('logger redaction (S-006)', () => {
    it('removes authorization and cookie headers', () => {
        const c = capture();
        const log = (0, src_1.createLogger)({ service: 'test', destination: c.stream });
        log.info({ req: { headers: { authorization: `Bearer ${JWT}`, cookie: 'sid=abc123' } } }, 'request');
        expect(c.text()).not.toContain(JWT);
        expect(c.text()).not.toContain('abc123');
        expect(c.text()).toContain('[REDACTED]');
    });
    it('removes credential fields at any depth', () => {
        const c = capture();
        const log = (0, src_1.createLogger)({ service: 'test', destination: c.stream });
        log.info({ a: { b: { c: { password: 'hunter2', client_secret: 's3cr3t-value', apiKey: 'k-123456' } } } }, 'nested');
        for (const s of ['hunter2', 's3cr3t-value', 'k-123456'])
            expect(c.text()).not.toContain(s);
    });
    it('scrubs tokens inside messages and errors', () => {
        const c = capture();
        const log = (0, src_1.createLogger)({ service: 'test', destination: c.stream });
        log.warn(`verification failed for Bearer ${JWT}`);
        log.error({ err: new Error(`bad token ${JWT}`) }, 'oops');
        log.info({ url: 'postgres://svc:pa55word@db:5432/thyron' }, 'connecting');
        expect(c.text()).not.toContain(JWT);
        expect(c.text()).not.toContain('pa55word');
    });
    it('keeps ordinary fields and adds the service name', () => {
        const c = capture();
        const log = (0, src_1.createLogger)({ service: 'core-api', destination: c.stream });
        log.info({ request_id: 'req_1234567890', status: 200 }, 'done');
        const line = JSON.parse(c.lines[0]);
        expect(line).toMatchObject({ service: 'core-api', request_id: 'req_1234567890', status: 200, level: 'info', msg: 'done' });
    });
});
describe('scrubString', () => {
    it.each([
        ['token=abcdef123', 'token=[REDACTED]'],
        ['Basic dXNlcjpwYXNz', 'Basic [REDACTED]'],
        ['nothing secret here', 'nothing secret here'],
    ])('%s', (input, expected) => expect((0, src_1.scrubString)(input)).toBe(expected));
});
describe('normaliseRequestId', () => {
    it('keeps a safe caller id', () => expect((0, src_1.normaliseRequestId)('abc-12345678')).toBe('abc-12345678'));
    it('replaces unsafe or missing ids', () => {
        expect((0, src_1.normaliseRequestId)('bad id\nwith newline')).toMatch(/^req_[0-9a-f]{32}$/);
        expect((0, src_1.normaliseRequestId)(undefined)).toMatch(/^req_/);
        expect((0, src_1.normaliseRequestId)('x'.repeat(500))).toMatch(/^req_/);
    });
});
describe('tracing', () => {
    it('stays off without an exporter endpoint', () => expect((0, src_1.startTracing)('test', {})).toBeNull());
});
//# sourceMappingURL=logger.test.js.map