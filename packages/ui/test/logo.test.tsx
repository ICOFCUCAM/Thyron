import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Radar } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { AppShell, Icon, ICON_STROKE_WIDTH, LOGO_COLOURS, LogoLockup, LogoMark, LogoWordmark, MODULE_ICONS, ModuleIcon, Wordmark } from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

const LOGO = join(__dirname, '..', '..', '..', 'docs', 'brand', 'logo');
const file = (n: string) => readFileSync(join(LOGO, n), 'utf8');
const BRAND = readFileSync(join(__dirname, '..', '..', '..', 'docs', 'brand', 'BRAND.md'), 'utf8');

/** The drawing of an SVG, without its root element, title, accessibility attributes and the class names the components add. */
function drawing(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const out: string[] = [];
  doc.querySelectorAll('rect, path').forEach((el) => {
    const attrs = [...el.attributes].filter((a) => a.name !== 'class').map((a) => `${a.name.toLowerCase()}=${a.value.toUpperCase()}`).sort();
    out.push(`${el.tagName}:${attrs.join(' ')}`);
  });
  return out;
}

describe('logo components', () => {
  const cases = [
    [LogoMark, 'thyron-mark.svg', 'thyron-mark-on-dark.svg'],
    [LogoWordmark, 'thyron-wordmark.svg', 'thyron-wordmark-on-dark.svg'],
    [LogoLockup, 'thyron-lockup.svg', 'thyron-lockup-on-dark.svg'],
  ] as const;

  for (const [Component, light, dark] of cases) {
    it(`${Component.name} draws ${light} and ${dark} exactly, with the same view box`, () => {
      for (const [variant, name] of [['on-light', light], ['on-dark', dark]] as const) {
        const { container, unmount } = render(<Component variant={variant} />);
        const svg = container.querySelector('svg')!;
        expect(drawing(svg.outerHTML), name).toEqual(drawing(file(name)));
        expect(svg.getAttribute('viewBox')).toBe(/viewBox="([^"]+)"/.exec(file(name))![1]);
        unmount();
      }
    });
  }

  it('the colours are those of the brand files', () => {
    expect(file('thyron-mark.svg')).toContain(`fill="${LOGO_COLOURS['on-light'].tile}"`);
    expect(file('thyron-mark-on-dark.svg')).toContain(`fill="${LOGO_COLOURS['on-dark'].tile}"`);
    expect(file('thyron-wordmark-on-dark.svg')).toContain(`fill="${LOGO_COLOURS['on-dark'].word}"`);
  });

  it('each logo is an image named THYRON; decorative ones are hidden; the width follows the proportions', () => {
    render(<><LogoMark /><LogoWordmark height={30} /><LogoLockup variant="on-dark" /><LogoMark decorative /></>);
    expect(screen.getAllByRole('img', { name: 'THYRON' })).toHaveLength(3);
    const svgs = document.querySelectorAll('svg');
    expect(svgs[1]!.getAttribute('width')).toBe('193');
    expect(svgs[3]!.getAttribute('aria-hidden')).toBe('true');
    expect(svgs[0]!.getAttribute('class')).toContain('thy-logo--auto');
  });

  it('the shell header shows the logo mark and wordmark, and the brand link is named THYRON', async () => {
    renderIn('ar', <AppShell navigation={[{ href: '/', label: 'x', current: true }]}><p>y</p></AppShell>);
    const brand = screen.getByRole('link', { name: 'THYRON' });
    expect(brand.querySelector('svg.thy-logo--mark')).toBeTruthy();
    expect(brand.querySelector('svg.thy-logo--wordmark[aria-hidden="true"]')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('Wordmark keeps its API', () => {
    render(<Wordmark />);
    expect(screen.getByRole('img', { name: 'THYRON' }).classList.contains('thy-wordmark')).toBe(true);
  });
});

describe('Icon (Lucide)', () => {
  it('is decorative by default, and an image with its name when labelled', async () => {
    render(<p>Radar <Icon icon={Radar} /> <Icon icon={Radar} label="Monitoring" size={24} /></p>);
    const [plain, named] = [...document.querySelectorAll('svg')];
    expect(plain!.getAttribute('aria-hidden')).toBe('true');
    expect(plain!.getAttribute('stroke-width')).toBe(String(ICON_STROKE_WIDTH));
    expect(screen.getByRole('img', { name: 'Monitoring' })).toBe(named);
    expect(named!.getAttribute('width')).toBe('24');
    expect(await axeViolations()).toEqual([]);
  });

  it('directional icons mirror right to left', () => {
    render(<Icon icon={Radar} directional />);
    expect(document.querySelector('svg')!.classList.contains('thy-icon--directional')).toBe(true);
  });

  it('every module of BRAND.md §5 has its icon, in one place', () => {
    const table = [...BRAND.slice(BRAND.indexOf('## 5. Icons'), BRAND.indexOf('## 6.')).matchAll(/^\| [^|]+ \| `([a-z0-9-]+)` \|$/gm)].map((m) => m[1]!);
    expect(table).toHaveLength(Object.keys(MODULE_ICONS).length);
    render(<>{Object.keys(MODULE_ICONS).map((m) => <ModuleIcon key={m} module={m as keyof typeof MODULE_ICONS} />)}</>);
    // Lucide marks each icon with its name; file-check-2 is now called file-check-corner.
    const rendered = [...document.querySelectorAll('svg')].map((s) => [...s.classList].find((c) => c.startsWith('lucide-'))!.slice('lucide-'.length));
    expect(rendered).toEqual(table.map((n) => (n === 'file-check-2' ? 'file-check-corner' : n)));
  });
});
