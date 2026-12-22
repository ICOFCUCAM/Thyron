import { axeViolations, expectAccessible } from '../support/a11y';
import { expect, test } from '../support/fixtures';

// The accessibility helper must fail on serious and critical violations, and only on those.
test('the accessibility helper fails a page with critical violations', async ({ page }) => {
  await page.setContent('<!doctype html><html lang="en"><title>t</title><main><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button></button></main></html>');
  const ids = (await axeViolations(page)).filter((v) => v.impact === 'critical').map((v) => v.id).sort();
  expect(ids).toEqual(['button-name', 'image-alt']);
  await expect(expectAccessible(page)).rejects.toThrow(/image-alt/);
});

test('the accessibility helper passes a clean page', async ({ page }) => {
  await page.setContent('<!doctype html><html lang="en"><title>t</title><main><h1>Fine</h1><button>Go</button></main></html>');
  await expectAccessible(page);
});
