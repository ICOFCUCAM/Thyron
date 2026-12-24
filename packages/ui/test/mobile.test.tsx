import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppShell, Table, TableReflowProvider } from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

// Mobile access (M15): the shell's menu, tables as cards, and the style rules
// that make them work on phones. jsdom has no layout, so the narrow-screen
// layout itself is checked in the browser (tests/e2e, specs/*/mobile.spec.ts).
const CSS = ['components.css', 'shell.css'].map((f) => readFileSync(join(__dirname, '..', 'src', 'components', f), 'utf8')).join('\n');
const SHELL = readFileSync(join(__dirname, '..', 'src', 'components', 'shell.css'), 'utf8');
const TOKENS = readFileSync(join(__dirname, '..', 'src', 'tokens', 'tokens.css'), 'utf8');
const NAV = [{ href: '/a', label: 'Content', current: true }, { href: '/b', label: 'Calendar' }];

describe('AppShell on a narrow screen', () => {
  // Phones (and 400 % zoom): the side navigation is an off-canvas drawer behind the top bar's Menu button.
  it('the Menu button opens the navigation as a modal drawer: focus moves in and is trapped, the rest is inert', async () => {
    renderIn('en', <AppShell navigation={NAV} actions={<button type="button">Help</button>}><p>Body</p></AppShell>);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    const drawer = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(drawer).getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(drawer.classList.contains('thy-sidenav--open')).toBe(false);
    expect(drawer.getAttribute('role')).toBeNull();
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(drawer.classList.contains('thy-sidenav--open')).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Main navigation' })).toBe(drawer);
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.querySelector('.thy-shell__column')!.hasAttribute('inert')).toBe(true);
    // Tab wraps inside the drawer.
    for (let i = 0; i < 8; i++) { await userEvent.tab(); expect(drawer.contains(document.activeElement)).toBe(true); }
    await userEvent.tab({ shift: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
  });

  it('Escape or the close button closes the drawer and returns focus to the Menu button; a link closes it', async () => {
    renderIn('en', <AppShell navigation={NAV}><p>Body</p></AppShell>);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(toggle);
    screen.getByRole('link', { name: 'Calendar' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(document.querySelector('.thy-shell__column')!.hasAttribute('inert')).toBe(false);
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Close the navigation' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    await userEvent.click(toggle);
    const link = screen.getByRole('link', { name: 'Calendar' });
    link.addEventListener('click', (e) => e.preventDefault());
    await userEvent.click(link);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('a new current page closes the drawer', async () => {
    let go: () => void = () => undefined;
    function Routed() {
      const [at, setAt] = useState('/a');
      go = () => setAt('/b');
      return <AppShell navigation={NAV.map((n) => ({ ...n, current: n.href === at }))}><p>Body</p></AppShell>;
    }
    renderIn('en', <Routed />);
    const toggle = screen.getByRole('button', { name: 'Menu' });
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { go(); });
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
  it('the shell turns its side navigation into a drawer below 48rem and keeps it in line above', () => {
    expect(SHELL).toMatch(/\.thy-shell__menu-toggle \{ display: none; \}/);
    const narrow = SHELL.slice(SHELL.indexOf('@media (max-width: 47.99rem)'));
    expect(narrow).toMatch(/\.thy-sidenav \{ display: none; \}/);
    expect(narrow).toMatch(/\.thy-sidenav--open \{\s*display: flex; position: fixed;/);
    expect(narrow).toMatch(/\.thy-shell__menu-toggle \{ display: inline-flex; \}/);
  });

  it('safe-area insets pad the shell, dialogs and toasts, the same on both sides (both text directions)', () => {
    expect(TOKENS).toMatch(/--thy-safe-inline: max\(env\(safe-area-inset-left, 0px\), env\(safe-area-inset-right, 0px\)\)/);
    for (const cls of ['thy-topbar', 'thy-shell__main', 'thy-dialog-layer', 'thy-toast-layer', 'thy-palette-layer']) {
      expect(CSS.match(new RegExp(`\\.${cls} \\{[^}]*var\\(--thy-safe-inline\\)`)), cls).not.toBeNull();
    }
    expect(CSS).toMatch(/\.thy-topbar \{[^}]*var\(--thy-safe-block-start\)/);
    expect(CSS).toMatch(/\.thy-sidenav \{[^}]*var\(--thy-safe-block-start\)[^}]*var\(--thy-safe-block-end\)/);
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
