import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/** axe-core, run inside the page (page.evaluate is not subject to the page's Content-Security-Policy). */
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
/** WCAG 2.2 Level AA (NFR-AC-01). */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FAILING = new Set(['serious', 'critical']);

export interface AxeViolation { id: string; impact: string | null; help: string; helpUrl: string; nodes: { target: string[] }[] }

export async function axeViolations(page: Page, opts: { include?: string; exclude?: string[] } = {}): Promise<AxeViolation[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(AXE_SOURCE);
  // Check the page as it settles: an element fading in (a toast, a dialog) has, mid-animation,
  // a lower contrast than it will have, which made the check fail at random. Infinite ones are left.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))),
    new Promise((r) => setTimeout(r, 2000)),
  ]));
  return page.evaluate(async ({ tags, include, exclude }) => {
    const axe = (window as unknown as { axe: { run: (ctx: unknown, o: unknown) => Promise<{ violations: AxeViolation[] }> } }).axe;
    const context = include ? { include: [include], exclude: exclude.map((e) => [e]) } : { exclude: exclude.map((e) => [e]) };
    const r = await axe.run(context, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, nodes: v.nodes.map((n) => ({ target: n.target })) }));
  }, { tags: TAGS, include: opts.include, exclude: opts.exclude ?? [] });
}

/** Fails the test when the page has serious or critical WCAG 2.2 AA violations; lists each with its elements. */
export async function expectAccessible(page: Page, opts: { include?: string; exclude?: string[] } = {}) {
  const failing = (await axeViolations(page, opts)).filter((v) => FAILING.has(v.impact ?? ''));
  const report = failing.map((v) => `${v.impact} ${v.id}: ${v.help} (${v.helpUrl}) at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(report, `accessibility violations on ${page.url()}`).toEqual([]);
}
