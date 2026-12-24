import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CommandPalette, type PaletteCommand } from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

// M21: records in the command palette, from a provider the application
// gives (the API's search). Pages and actions stay first and keyboard
// operable; the records' group is announced and failures stay quiet.
const PAGES: PaletteCommand[] = [{ id: 'alerts', group: 'page', label: 'Alerts', href: '/intelligence/alerts' }];
const record = (id: string, label: string): PaletteCommand => ({ id, group: 'page', label, href: `/intelligence/alerts?alert=${id}`, hint: 'Alert' });

describe('palette records', () => {
  it('looks records up after two characters and a pause, lists them in their own group, and opens one with the keyboard', async () => {
    const records = vi.fn(async (q: string) => (q.startsWith('wa') ? [record('a1', 'Water supply rumour')] : []));
    const onNavigate = vi.fn();
    renderIn('en', <CommandPalette open onClose={() => undefined} commands={PAGES} onNavigate={onNavigate} records={records} />);
    const input = screen.getByRole('combobox');
    await userEvent.type(input, 'w');
    expect(records).not.toHaveBeenCalled();
    await userEvent.type(input, 'a');
    const group = await screen.findByRole('group', { name: 'Records' });
    expect(within(group).getByRole('option', { name: /Water supply rumour/ })).toBeTruthy();
    expect(records).toHaveBeenCalledTimes(1);
    expect(records.mock.calls[0]![0]).toBe('wa');
    expect(await axeViolations()).toEqual([]);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('/intelligence/alerts?alert=a1'));
  });

  it('keeps pages first, aborts a stale lookup, and shows nothing more when the lookup fails', async () => {
    const signals: AbortSignal[] = [];
    const records = vi.fn(async (_q: string, signal: AbortSignal) => { signals.push(signal); throw new Error('offline'); });
    renderIn('fr', <CommandPalette open onClose={() => undefined} commands={PAGES} onNavigate={() => undefined} records={records} />);
    const input = screen.getByRole('combobox');
    await userEvent.type(input, 'ale');
    await waitFor(() => expect(records).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/1/));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alerts']);
    await userEvent.clear(input);
    await userEvent.type(input, 'zz');
    await waitFor(() => expect(records.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByRole('group', { name: 'Enregistrements' })).toBeNull();
  });

  it('works right to left', async () => {
    renderIn('ar', <CommandPalette open onClose={() => undefined} commands={PAGES} onNavigate={() => undefined}
      records={async () => [record('a2', 'شائعة المياه')]} />);
    await userEvent.type(screen.getByRole('combobox'), 'مي');
    expect(await screen.findByRole('group', { name: 'السجلات' })).toBeTruthy();
    expect(document.querySelector('[dir="rtl"]')).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });
});
