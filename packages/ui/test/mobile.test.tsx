import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppShell, Table, TableReflowProvider } from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

// Mobile access (M15): the shell's menu, tables as cards, and the style rules
// that make them work on phones. jsdom has no layout, so the narrow-screen
// layout itself is checked in the browser (tests/e2e, specs/*/mobile.spec.ts).
const CSS = readFileSync(join(__dirname, '..', 'src', 'components', 'components.css'), 'utf8');
const TOKENS = readFileSync(join(__dirname, '..', 'src', 'tokens', 'tokens.css'), 'utf8');
const NAV = [{ href: '/a', label: 'Content', current: true }, { href: '/b', label: 'Calendar' }];

describe('AppShell on a narrow screen', () => {
  it('a Menu button discloses the navigation and the actions', async () => {
    renderIn('en', <AppShell navigation={NAV} actions={<button type="button">Sign out</button>}><p>Body</p></AppShell>);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(panel).getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(panel.classList.contains('thy-shell__panel--open')).toBe(false);
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.classList.contains('thy-shell__panel--open')).toBe(true);
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('Escape closes the open menu and returns focus to the button; a link closes it', async () => {
    renderIn('en', <AppShell navigation={NAV}><p>Body</p></AppShell>);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(toggle);
    screen.getByRole('link', { name: 'Calendar' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    // Also with focus still on the button itself.
    await userEvent.click(toggle);
    await userEvent.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(toggle);
    const link = screen.getByRole('link', { name: 'Calendar' });
    link.addEventListener('click', (e) => e.preventDefault());
    await userEvent.click(link);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('a new current page closes the menu', async () => {
    function Routed() {
      const [at, setAt] = useState('/a');
      return <AppShell navigation={NAV.map((n) => ({ ...n, current: n.href === at }))} actions={<button type="button" onClick={() => setAt('/b')}>Go</button>}><p>Body</p></AppShell>;
    }
    renderIn('en', <Routed />);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('has no Menu button when there is nothing to fold, and is accessible open, in Arabic', async () => {
    const { unmount } = renderIn('en', <AppShell><p>Body</p></AppShell>);
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    unmount();
    renderIn('ar', <AppShell navigation={NAV} actions={<span />}><p>Body</p></AppShell>);
    await userEvent.click(screen.getByRole('button', { name: 'القائمة' }));
    expect(await axeViolations()).toEqual([]);
  });
});

describe('Table as cards', () => {
  const rows = [{ id: '1', name: 'Alpha', amount: 3 }, { id: '2', name: 'Beta', amount: 10 }];
  const columns = [{ key: 'name', header: 'Name', sortable: true, rowHeader: true }, { key: 'amount', header: 'Amount', align: 'end' as const }, { key: 'actions', header: 'Actions', cell: () => <button type="button">Open</button> }];

  it('keeps table semantics with explicit roles, and labels each cell with its column (hidden from assistive technology)', async () => {
    const onSort = vi.fn();
    renderIn('en', <Table reflow="cards" caption="Jobs" rows={rows} rowKey={(r) => r.id} columns={columns} sort={{ key: 'name', direction: 'ascending' }} onSortChange={onSort} />);
    const table = screen.getByRole('table', { name: 'Jobs' });
    expect(table.getAttribute('role')).toBe('table');
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByRole('rowheader', { name: 'Alpha' })).toBeTruthy();
    expect(screen.getAllByRole('cell', { name: '3' })).toHaveLength(1);
    const labels = [...document.querySelectorAll('tbody [data-label]')].map((c) => c.getAttribute('data-label'));
    expect(labels).toEqual(['Name', 'Amount', 'Actions', 'Name', 'Amount', 'Actions']);
    // The label is the style sheet's, not part of the cell's text.
    expect(screen.getByRole('rowheader', { name: 'Alpha' }).textContent).toBe('Alpha');
    expect(document.querySelector('.thy-table-wrap--cards')).not.toBeNull();
    expect(document.querySelector('th.thy-table__head--sortable')).not.toBeNull();
    await userEvent.click(within(screen.getByRole('columnheader', { name: /Name/ })).getByRole('button'));
    expect(onSort).toHaveBeenCalledWith({ key: 'name', direction: 'descending' });
    expect(await axeViolations()).toEqual([]);
  });

  it('a column without a text header gets no label, unless it gives one', () => {
    renderIn('en', <Table reflow="cards" caption="Jobs" rows={rows} rowKey={(r) => r.id}
      columns={[{ key: 'name', header: 'Name' }, { key: 'x', header: '' }, { key: 'amount', header: <abbr title="Amount">Amt</abbr>, cardLabel: 'Amount' }, { key: 'id', header: <b>Id</b> }]} />);
    expect([...document.querySelectorAll('tbody tr')][0]!.querySelectorAll('td').length).toBe(4);
    expect([...[...document.querySelectorAll('tbody tr')][0]!.querySelectorAll('td')].map((c) => c.getAttribute('data-label'))).toEqual(['Name', null, 'Amount', null]);
  });

  it('the provider sets the default; a table can still choose to scroll', () => {
    renderIn('ar', <TableReflowProvider value="cards">
      <Table caption="A" rows={rows} rowKey={(r) => r.id} columns={columns} />
      <Table caption="B" reflow="scroll" rows={rows} rowKey={(r) => r.id} columns={columns} />
    </TableReflowProvider>);
    const [a, b] = [...document.querySelectorAll('.thy-table-wrap')];
    expect(a!.classList.contains('thy-table-wrap--cards')).toBe(true);
    expect(b!.classList.contains('thy-table-wrap--cards')).toBe(false);
    expect(b!.querySelector('[data-label]')).toBeNull();
    expect(b!.querySelector('table')!.hasAttribute('role')).toBe(false);
  });

  it('without a provider, tables scroll as before', () => {
    renderIn('en', <Table caption="A" rows={rows} rowKey={(r) => r.id} columns={columns} />);
    expect(document.querySelector('.thy-table-wrap--cards')).toBeNull();
    expect(document.querySelector('.thy-table-scroll')!.getAttribute('tabindex')).toBe('0');
  });
});

describe('style rules for phones and tablets', () => {
  it('the shell folds its navigation below 48rem and keeps it in line above', () => {
    expect(CSS).toMatch(/\.thy-shell__panel \{ display: contents; \}/);
    expect(CSS).toMatch(/\.thy-shell__menu-toggle \{ display: none; \}/);
    const narrow = CSS.slice(CSS.indexOf('@media (max-width: 47.99rem)'));
    expect(narrow).toMatch(/\.thy-shell__panel \{ display: none; \}/);
    expect(narrow).toMatch(/\.thy-shell__panel--open \{/);
  });

  it('safe-area insets pad the shell, dialogs and toasts, the same on both sides (both text directions)', () => {
    expect(TOKENS).toMatch(/--thy-safe-inline: max\(env\(safe-area-inset-left, 0px\), env\(safe-area-inset-right, 0px\)\)/);
    for (const cls of ['thy-shell__bar', 'thy-shell__main', 'thy-dialog-layer', 'thy-toast-layer']) {
      expect(CSS.match(new RegExp(`\\.${cls} \\{[^}]*var\\(--thy-safe-inline\\)`)), cls).not.toBeNull();
    }
    expect(CSS).toMatch(/\.thy-shell__header \{[^}]*var\(--thy-safe-block-start\)/);
  });

  it('touch screens get larger targets; small buttons too', () => {
    // In either density (data-density="compact" included), small buttons too.
    expect(TOKENS).toMatch(/@media \(pointer: coarse\) \{\s*:root, \[data-density\] \{ --thy-control-block-size: 2\.75rem; --thy-control-block-size-small: 2\.75rem; \}/);
    expect(CSS).toMatch(/\.thy-button--small \{ min-block-size: var\(--thy-control-block-size-small\);/);
  });

  it('wide tables never widen the page; tables in cards reflow by their own width', () => {
    expect(CSS).toMatch(/\.thy-table-scroll \{[^}]*contain: inline-size/);
    expect(CSS).toMatch(/\.thy-table-wrap--cards \{ container: thy-table \/ inline-size;/);
    expect(CSS).toMatch(/@container thy-table \(max-width: 36rem\)/);
    expect(CSS).toMatch(/content: attr\(data-label\) \/ "";/);
  });

  it('text is not enlarged by the browser on its own, and nothing fixes the orientation', () => {
    expect(CSS).toMatch(/text-size-adjust: 100%/);
    expect(CSS + TOKENS).not.toMatch(/orientation:\s*(portrait|landscape)/);
  });
});
