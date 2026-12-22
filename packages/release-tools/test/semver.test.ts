import { compareVersions, isValidRange, parseVersion, satisfies } from '../src';

describe('versions', () => {
  it('parse semantic versions', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseVersion('v2.0.0-rc.1+build.5')).toEqual({ major: 2, minor: 0, patch: 0, pre: ['rc', 1] });
    for (const bad of ['1.2', '01.2.3', '1.2.3-', '1.2.3-01', 'x', '', '1.2.3.4']) expect(parseVersion(bad)).toBeNull();
  });
  it('order versions by precedence, pre-releases first', () => {
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0'];
    for (let i = 1; i < order.length; i++) expect(compareVersions(parseVersion(order[i - 1]!)!, parseVersion(order[i]!)!)).toBe(-1);
    expect(compareVersions(parseVersion('1.0.0+a')!, parseVersion('1.0.0+b')!)).toBe(0);
  });
});

describe('ranges (licensed_version_scope)', () => {
  const cases: [string, string, boolean][] = [
    ['>=2.0.0 <3.0.0', '2.0.0', true], ['>=2.0.0 <3.0.0', '2.99.99', true], ['>=2.0.0 <3.0.0', '3.0.0', false], ['>=2.0.0 <3.0.0', '1.9.9', false],
    ['>=2.0.0 <3.0.0', '3.0.0-rc.1', false], ['>=2.0.0 <3.0.0', '2.5.0-beta', false], ['>=2.5.0-beta <3.0.0', '2.5.0-beta.2', true],
    ['^2.1.0', '2.1.0', true], ['^2.1.0', '2.9.0', true], ['^2.1.0', '3.0.0', false], ['^2.1.0', '2.0.9', false],
    ['^0.2.3', '0.2.9', true], ['^0.2.3', '0.3.0', false], ['^0.0.3', '0.0.4', false], ['^2', '2.7.1', true], ['^2', '3.0.0', false],
    ['~2.1.0', '2.1.9', true], ['~2.1.0', '2.2.0', false], ['~2', '2.9.9', true],
    ['2.x', '2.4.1', true], ['2.x', '3.0.0', false], ['2.1.*', '2.1.7', true], ['2.1', '2.2.0', false], ['*', '9.9.9', true],
    ['2.0.0', '2.0.0', true], ['=2.0.0', '2.0.1', false], ['<=2.1', '2.1.5', true], ['<=2.1', '2.2.0', false], ['>2.1', '2.1.9', false], ['>2.1', '2.2.0', true], ['<2', '1.99.0', true], ['<2', '2.0.0', false],
    ['1.0.0 - 1.4.0', '1.4.0', true], ['1.0.0 - 1.4.0', '1.4.1', false], ['1.0.0 - 1.4', '1.4.9', true], ['1.0.0 - 1.4', '1.5.0', false],
    ['^1.0.0 || ^3.0.0', '2.0.0', false], ['^1.0.0 || ^3.0.0', '3.1.0', true], ['>= 2.0.0 < 3.0.0', '2.2.2', true],
  ];
  it.each(cases)('%s with %s is %s', (range, version, expected) => expect(satisfies(version, range)).toBe(expected));
  it('rejects invalid ranges and versions', () => {
    for (const bad of ['', '   ', '>=', 'abc', '1.x.3', '>=1.0.0 ||', '^x.1', '1.0.0 - ']) expect(isValidRange(bad)).toBe(false);
    expect(satisfies('not-a-version', '*')).toBe(false);
    expect(satisfies('1.0.0', 'garbage')).toBe(false);
  });
});
