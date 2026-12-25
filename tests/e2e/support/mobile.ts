import { expect, type Page } from '@playwright/test';

/**
 * Mobile access (M15): phone and tablet emulation in Chromium, and checks for
 * WCAG 2.2 AA on small screens: reflow at 320 CSS px with no horizontal
 * scrolling (1.4.10), target size (2.5.8), orientation (1.3.4) and zoom.
 * Each viewport is a CSS-pixel size with touch and a mobile viewport; no
 * locale or time zone is implied (specs set their own).
 */
export interface MobileView { name: string; viewport: { width: number; height: number }; deviceScaleFactor: number; isMobile: true; hasTouch: true }
const view = (name: string, width: number, height: number): MobileView =>
  ({ name, viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

export const PHONE_320 = view('phone 320×568 portrait', 320, 568);
export const PHONE_375 = view('phone 375×667 portrait', 375, 667);
export const PHONE_414 = view('phone 414×896 portrait', 414, 896);
export const PHONE_LANDSCAPE = view('phone 740×360 landscape', 740, 360);
export const TABLET_LANDSCAPE = view('tablet 1024×768 landscape', 1024, 768);
/** Use with test.use(): the device part of a MobileView. */
export const device = ({ viewport, deviceScaleFactor, isMobile, hasTouch }: MobileView) => ({ viewport, deviceScaleFactor, isMobile, hasTouch });

/** Fails when the page scrolls sideways, naming the elements that stick out (scrolling regions excepted). */
export async function expectNoHorizontalOverflow(page: Page) {
  // Measure the page as it settles: an element sliding in (a toast, a card) is, mid-animation, out of place.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))),
    new Promise((r) => setTimeout(r, 2000)),
  ]));
  const report = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrolls = document.documentElement.scrollWidth;
    if (scrolls <= width) return null;
    const insideScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true;
      }
      return false;
    };
    const out = [...document.body.querySelectorAll('*')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > width + 1 || r.left < -1) && !insideScroller(el);
    }).slice(0, 8).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} [${Math.round(el.getBoundingClientRect().left)}, ${Math.round(el.getBoundingClientRect().right)}]`);
    return { width, scrolls, out };
  });
  expect(report, `horizontal overflow on ${page.url()}`).toBeNull();
}

/**
 * Fails when a visible control is smaller than 24 by 24 CSS px (WCAG 2.2, 2.5.8). Links inside
 * running text and inputs whose label is also their target (check boxes, radio buttons) are exempt, as WCAG allows.
 */
export async function expectTargetSizes(page: Page) {
  const small = await page.evaluate(() => {
    const sel = 'button, select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), [role="tab"], nav a, .thy-shell__brand';
    return [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
      if (el.closest('[inert], [aria-hidden="true"]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden') return false;
      if (el.closest('.thy-visually-hidden') || r.width <= 1) return false;
      return r.width < 24 || r.height < 24;
    }).map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`);
  });
  expect(small, `controls smaller than 24×24 CSS px on ${page.url()}`).toEqual([]);
}

/** The viewport lets the user zoom: no maximum-scale or user-scalable=no (WCAG 1.4.4). */
export async function expectZoomAllowed(page: Page) {
  const content = await page.locator('meta[name="viewport"]').getAttribute('content');
  expect(content).toContain('width=device-width');
  expect(content).not.toMatch(/maximum-scale|minimum-scale|user-scalable\s*=\s*(no|0)/i);
}

/** The shell's menu button (narrow screens). */
export const menuButton = (page: Page, name: string | RegExp = 'Menu') => page.getByRole('button', { name, exact: typeof name === 'string' });

/** Opens the folded menu when it is closed (narrow screens); nothing on wide screens. */
export async function openMenu(page: Page, name: string | RegExp = 'Menu') {
  const toggle = menuButton(page, name);
  if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/** The service worker's caches: name and the paths each holds. */
export async function shellCaches(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
    return out;
  });
}

/** Waits until the shell service worker is active and controls the page. */
export async function shellWorkerReady(page: Page) {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 10_000 }).toBe(true);
}
