import { canonicalHash, canonicalJson, isDate, isTimestamp, parseCanonical } from '../src';

describe('canonical JSON (the court-export rules)', () => {
  it('sorts keys at every level and has no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  });
  it('leaves out undefined values and keeps null', () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });
  it('holds integers only', () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow('integers only');
    expect(() => canonicalJson({ a: Number.MAX_SAFE_INTEGER + 1 })).toThrow('integers only');
  });
  it('hashes the same value the same way whatever the key order', () => {
    expect(canonicalHash({ a: 1, b: 2 })).toBe(canonicalHash({ b: 2, a: 1 }));
    expect(canonicalHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
  it('escapes unicode as JSON does', () => {
    expect(canonicalJson({ name: 'Wanjirũ "K"' })).toBe('{"name":"Wanjirũ \\"K\\""}');
  });
  it('accepts only text in canonical form', () => {
    expect(parseCanonical('{"a":1,"b":2}\n')).toEqual({ value: { a: 1, b: 2 } });
    expect(parseCanonical('{"b":2,"a":1}')).toHaveProperty('error');
    expect(parseCanonical('{"a": 1}')).toHaveProperty('error');
    expect(parseCanonical('{"a":1,"a":2}')).toHaveProperty('error');
    expect(parseCanonical('{"a":1.0}')).toHaveProperty('error');
    expect(parseCanonical('nope')).toEqual({ error: 'not valid JSON' });
  });
  it('recognises timestamps and dates', () => {
    expect(isTimestamp('2026-12-22T10:00:00Z')).toBe(true);
    expect(isTimestamp('2026-12-22T10:00:00.123Z')).toBe(true);
    expect(isTimestamp('2026-12-22T10:00:00+01:00')).toBe(false);
    expect(isTimestamp(5)).toBe(false);
    expect(isDate('2028-02-29')).toBe(true);
    expect(isDate('2027-02-29')).toBe(false);
    expect(isDate('2027-13-01')).toBe(false);
  });
});
