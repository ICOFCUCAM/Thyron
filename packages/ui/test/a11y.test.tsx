import { ApiError } from '@thyron/web-core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ar from '../gallery/messages/ar.json' with { type: 'json' };
import en from '../gallery/messages/en.json' with { type: 'json' };
import fr from '../gallery/messages/fr.json' with { type: 'json' };
import { Showcase } from '../gallery/Showcase.js';
import { ConfirmAction, ErrorBoundary, ThyronProvider, ToastProvider } from '../src/index.js';
import { axeViolations, localeFor, renderIn } from './support/render.js';
import { render } from '@testing-library/react';

function renderShowcase(language: 'en' | 'fr' | 'ar') {
  return render(
    <ThyronProvider locale={localeFor(language)} catalogues={{ en, fr, ar }}>
      <ToastProvider><Showcase currency="EUR" /></ToastProvider>
    </ThyronProvider>,
  );
}

describe('axe-core finds no violations', () => {
  it('(the check itself catches a violation)', async () => {
    render(<div><input type="text" /><img src="x.png" /></div>);
    const v = await axeViolations();
    expect(v.some((x) => x.startsWith('label'))).toBe(true);
    expect(v.some((x) => x.startsWith('image-alt'))).toBe(true);
  });

  for (const language of ['en', 'fr', 'ar'] as const) {
    it(`every component, in ${language}`, async () => {
      renderShowcase(language);
      expect(await axeViolations()).toEqual([]);
    });
  }

  it('with the error summary, an open dialog and a toast', async () => {
    renderShowcase('ar');
    await userEvent.click(screen.getAllByRole('button', { name: 'إرسال للمراجعة' }).find((b) => b.getAttribute('type') === 'submit')!);
    expect(screen.getByRole('alert', { name: 'توجد مشكلة' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'عرض رسالة' }));
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'فتح مربع الحوار' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a confirmation with a refused reason, and the error boundary', async () => {
    function Boom(): never { throw new ApiError({ code: 'request.conflict', status: 409, title: 'x', requestId: 'r' }); }
    const { unmount } = renderIn('en', <ConfirmAction triggerLabel="Revoke" title="Revoke access?" confirmLabel="Revoke now" onConfirm={async () => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Revoke now' }));
    expect(await axeViolations()).toEqual([]);
    unmount();
    const original = console.error;
    console.error = () => undefined;
    renderIn('fr', <main><ErrorBoundary><Boom /></ErrorBoundary></main>);
    console.error = original;
    expect(await axeViolations()).toEqual([]);
  });
});
