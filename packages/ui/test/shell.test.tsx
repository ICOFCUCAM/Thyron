import { createAuth, createPreferenceStore, type PreferenceStore } from '@thyron/web-core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AppShell, AuthProvider, CodeLabel, EmptyState, FirstRunChecklist, matchCommands, NotificationCenter, PageHeader, readableCode, WorkspaceSwitcher,
  type NavSection, type PaletteCommand,
} from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

// The application shell (M20): side navigation, top bar, user menu, command palette, shortcuts,
// page header, plain-language codes, first-run checklist and empty state.

const SECTIONS: NavSection[] = [
  { id: 'work', label: 'Work', items: [
    { href: '/', label: 'Overview', icon: 'dashboard', shortcut: 'o', current: true },
    { href: '/incidents', label: 'Incidents', icon: 'incidents', shortcut: 'i', keywords: ['crisis'] },
  ] },
  { id: 'admin', label: 'Administration', items: [{ href: '/settings', label: 'Settings', icon: 'settings', shortcut: 's' }] },
];
const LANGS = { value: 'en', options: [{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }, { value: 'ar', label: 'العربية', lang: 'ar', dir: 'rtl' as const }], onChange: vi.fn() };

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
}
function store(): PreferenceStore { return createPreferenceStore({ app: 'test', subject: 'u1', storage: memoryStorage() }); }

function Shell({ prefs = store(), onNavigate = vi.fn(), commands = [] as PaletteCommand[], children = <p>Body</p>, language = 'en' as 'en' | 'ar' }) {
  return renderIn(language, (
    <AppShell sections={SECTIONS} navigationLabel="Main" product="Console" preferences={prefs} onNavigate={onNavigate} commands={commands}
      user={{ name: 'Owner Abena', role: 'Agency owner' }} languages={LANGS}
      workspace={<WorkspaceSwitcher label="Workspace" value="w1" options={[{ value: 'w1', label: 'Communications', description: 'Ministry' }, { value: 'w2', label: 'Intelligence' }]} onChange={vi.fn()} />}
      notifications={<button type="button">Bell</button>}>
      {children}
    </AppShell>
  ));
}

afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-density');
});

describe('side navigation', () => {
  it('has the landmarks, groups with headings, the current page, module icons hidden from assistive technology, and the workspace switcher on top', () => {
    Shell({});
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('list', { name: 'Work' })).toBeTruthy();
    expect(within(nav).getByRole('list', { name: 'Administration' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
    expect(nav.querySelectorAll('svg[aria-hidden="true"]').length).toBe(3);
    expect(screen.getByRole('link', { name: 'THYRON Console' })).toBeTruthy();
    const ws = screen.getByRole('combobox', { name: 'Workspace' });
    expect(ws.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('collapses to icons, keeps every link named, and remembers the choice per person', async () => {
    const prefs = store();
    const { unmount } = Shell({ prefs });
    const collapse = screen.getByRole('button', { name: 'Collapse the navigation' });
    expect(collapse.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(collapse);
    expect(collapse.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.thy-shell--collapsed')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Incidents' }).getAttribute('title')).toBe('Incidents');
    expect(prefs.get('shell.nav')).toBe('collapsed');
    unmount();
    Shell({ prefs });
    expect(document.querySelector('.thy-shell--collapsed')).not.toBeNull();
  });

  it('marks directional icons to mirror right to left, and is accessible in Arabic', async () => {
    Shell({ language: 'ar' });
    expect(document.querySelector('.thy-sidenav__collapse .thy-icon--directional')).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('top bar and user menu', () => {
  it('the user menu holds the name, role, language, theme, density and shortcuts; Escape closes it and returns focus', async () => {
    const prefs = store();
    Shell({ prefs });
    const button = screen.getByRole('button', { name: /Owner Abena/ });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('group', { name: 'Your account' });
    expect(within(panel).getByText('Agency owner')).toBeTruthy();
    await userEvent.selectOptions(within(panel).getByLabelText('Language'), 'fr');
    expect(LANGS.onChange).toHaveBeenCalledWith('fr');
    await userEvent.click(within(panel).getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await userEvent.click(within(panel).getByRole('radio', { name: 'Compact' }));
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(prefs.get('shell.theme')).toBe('dark');
    expect(prefs.get('shell.density')).toBe('compact');
    await userEvent.click(within(panel).getByRole('radio', { name: 'System' }));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(await axeViolations()).toEqual([]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Your account' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('offers sign-out where there is a sign-in, and closes when focus or a click goes elsewhere', async () => {
    const auth = createAuth({ issuer: 'https://id.example.test', clientId: 'c', apiBaseUrl: 'https://api.example.test/api/v1' }, { origin: 'https://app.example.test' });
    const signOut = vi.spyOn(auth, 'signOut').mockResolvedValue(undefined);
    renderIn('en', <AuthProvider auth={auth}><AppShell navigation={[{ href: '/', label: 'Home', current: true }]} user={{ name: 'Kofi' }}><button type="button">Elsewhere</button></AppShell></AuthProvider>);
    await userEvent.click(screen.getByRole('button', { name: /Kofi/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /Kofi/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('group', { name: 'Your account' })).toBeNull();
  });

  it('the notification bell keeps its behaviour: the unread count in its name and a badge', async () => {
    const source = { list: vi.fn(async () => []), summary: vi.fn(async () => ({ unread: 120, unread_critical: 0 })), markRead: vi.fn(), markAllRead: vi.fn() };
    renderIn('en', <AppShell navigation={[{ href: '/', label: 'Home' }]} notifications={<NotificationCenter source={source} />}><p /></AppShell>);
    const bell = await screen.findByRole('button', { name: 'Notifications, 120 unread' });
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Notifications, 120 unread' })).toBe(bell);
    expect(bell.querySelector('.thy-notices__count')!.textContent).toBe('99+');
  });
});

describe('command palette', () => {
  it('opens with Ctrl+K (also while typing) and with the search field; follows the combobox pattern; Enter goes to the page', async () => {
    const go = vi.fn();
    Shell({ onNavigate: go, children: <input aria-label="Notes" /> });
    screen.getByRole('textbox', { name: 'Notes' }).focus();
    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    const input = within(dialog).getByRole('combobox', { name: 'Search pages and actions' });
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const listbox = within(dialog).getByRole('listbox');
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(within(listbox).getByRole('group', { name: 'Pages' })).toBeTruthy();
    expect(within(listbox).getByRole('group', { name: 'Actions' })).toBeTruthy();
    const first = within(listbox).getAllByRole('option')[0]!;
    expect(input.getAttribute('aria-activedescendant')).toBe(first.id);
    expect(first.getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{ArrowDown}');
    const second = within(listbox).getAllByRole('option')[1]!;
    expect(input.getAttribute('aria-activedescendant')).toBe(second.id);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(input.getAttribute('aria-activedescendant')).toBe(within(listbox).getAllByRole('option').at(-1)!.id);
    await userEvent.type(input, 'cris');
    expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual(['IncidentsWorkg i']);
    expect(screen.getByRole('status').textContent).toBe('1 result');
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
    await waitFor(() => expect(go).toHaveBeenCalledWith('/incidents'));
  });

  it('traps focus, closes on Escape and returns focus; says when nothing matches; runs safe actions', async () => {
    Shell({});
    const search = screen.getByRole('button', { name: /Search pages and actions/ });
    search.focus();
    await userEvent.click(search);
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(document.querySelector('.thy-shell')!.closest('[inert]')).not.toBeNull();
    await userEvent.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    const input = within(dialog).getByRole('combobox');
    await userEvent.type(input, 'zzzz');
    expect(within(dialog).getByText('Nothing matches “zzzz”.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('No results');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(search);
    await userEvent.keyboard('{Control>}k{/Control}');
    await userEvent.type(within(screen.getByRole('dialog')).getByRole('combobox'), 'dark theme');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
  });

  it('lists only the pages it is given (the application checks permissions), with the application’s own entries, and is accessible in Arabic', async () => {
    Shell({ language: 'ar', commands: [{ id: 'new', group: 'action', label: 'مسودة جديدة', href: '/content/new' }, { id: 'p', group: 'page', label: 'التنبيهات', href: '/alerts' }] });
    await userEvent.keyboard('{Control>}k{/Control}');
    const labels = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.querySelector('.thy-palette__label')!.textContent);
    expect(labels.slice(0, 4)).toEqual(['Overview', 'Incidents', 'Settings', 'التنبيهات']);
    expect(labels).toContain('مسودة جديدة');
    expect(await axeViolations()).toEqual([]);
  });

  it('matching ignores case and accents, prefers label matches, and needs every word', () => {
    const cmds: PaletteCommand[] = [
      { id: 'a', group: 'page', label: 'Réglages', href: '/s' },
      { id: 'b', group: 'page', label: 'Analytics', href: '/a', keywords: ['reglages report'] },
      { id: 'c', group: 'page', label: 'Publishing calendar', href: '/c' },
    ];
    expect(matchCommands(cmds, 'reglages').map((c) => c.id)).toEqual(['a', 'b']);
    expect(matchCommands(cmds, 'cal pub').map((c) => c.id)).toEqual(['c']);
    expect(matchCommands(cmds, '').length).toBe(3);
    expect(matchCommands(cmds, '(').length).toBe(0);
  });
});

describe('keyboard shortcuts', () => {
  it('g then a letter goes to a page, / opens the palette, ? the sheet; never while typing', async () => {
    const go = vi.fn();
    Shell({ onNavigate: go, children: <input aria-label="Notes" /> });
    await userEvent.keyboard('gi');
    expect(go).toHaveBeenCalledWith('/incidents');
    screen.getByRole('textbox', { name: 'Notes' }).focus();
    await userEvent.keyboard('gs?/');
    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard('?');
    const sheet = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(sheet).getByText('Go to Incidents')).toBeTruthy();
    expect(within(sheet).getAllByRole('row').length).toBeGreaterThan(5);
    // Single keys do nothing while a dialog is open.
    await userEvent.keyboard('gs');
    expect(go).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('/');
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
  });

  it('the chord expires and a modifier cancels it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const go = vi.fn();
    Shell({ onNavigate: go });
    fireEvent.keyDown(document.body, { key: 'g' });
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.keyDown(document.body, { key: 'i' });
    expect(go).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'g' });
    fireEvent.keyDown(document.body, { key: 'i', altKey: true });
    fireEvent.keyDown(document.body, { key: 'i' });
    expect(go).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('page header, codes, checklist and empty state', () => {
  it('the page header has breadcrumbs, the one h1, a description and the actions with the primary one last', () => {
    renderIn('en', <PageHeader title="Overview" description="All countries" crumbs={[{ label: 'Home', href: '/' }, { label: 'Overview' }]}
      actions={<button type="button">Export</button>} primaryAction={<button type="button">New incident</button>} titleProps={{ 'data-page-title': '' }} />);
    expect(screen.getByRole('navigation', { name: 'You are here' })).toBeTruthy();
    const h1 = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(h1.getAttribute('tabindex')).toBe('-1');
    expect(h1.hasAttribute('data-page-title')).toBe(true);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Export', 'New incident']);
  });

  it('technical codes read in plain language with the code in monospace, in the session language', () => {
    const { unmount } = renderIn('en', <><CodeLabel code="af-shared-1" /><CodeLabel code="eu-west-2" /><CodeLabel code="x9-zz" /><CodeLabel code={null} /></>);
    const first = screen.getByText('Africa shared 1').closest('.thy-code-label')!;
    expect(first.getAttribute('title')).toBe('af-shared-1');
    expect(first.querySelector('code')!.textContent).toBe('af-shared-1');
    expect(first.querySelector('code')!.getAttribute('dir')).toBe('ltr');
    expect(screen.getByText('Europe west 2')).toBeTruthy();
    expect(screen.getByText('x9-zz').tagName).toBe('CODE');
    unmount();
    renderIn('fr', <CodeLabel code="af-dedicated-prod-2" />);
    expect(screen.getByText('Afrique dédié production 2')).toBeTruthy();
  });

  it('readableCode says when it knows nothing of a code', () => {
    const t = (k: string, v?: Record<string, unknown>) => (k === 'ui.code.numbered' ? `${v!.name} ${v!.number}` : k === 'ui.code.part.shared' ? 'shared' : k);
    const i18n = { t, translator: { has: (k: string) => k === 'ui.code.part.shared' }, fmt: { number: (n: number) => String(n) } } as never;
    expect(readableCode('ug-shared-3', i18n)).toEqual({ code: 'ug-shared-3', label: 'UG shared 3', known: true });
    expect(readableCode('abc-1', i18n)).toEqual({ code: 'abc-1', label: 'abc-1', known: false });
  });

  it('the first-run checklist shows progress, lets steps be ticked, and stays dismissed for the person', async () => {
    const prefs = store();
    const steps = [{ id: 'acct', label: 'Connect an account', href: '/accounts', done: true }, { id: 'draft', label: 'Write a first draft', href: '/content/new' }];
    const list = <FirstRunChecklist id="editor" title="Get started" intro="Two steps" steps={steps} />;
    const { unmount } = renderIn('en', <AppShell navigation={[{ href: '/', label: 'Home' }]} preferences={prefs}>{list}</AppShell>);
    expect(screen.getByText('1 of 2 done')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connect an account' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Mark as done: Write a first draft' }));
    expect(screen.getByText('2 of 2 done')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/All done/);
    await userEvent.click(screen.getByRole('button', { name: 'Hide the getting-started list' }));
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull();
    expect(prefs.get('checklist.editor')).toBe('dismissed');
    unmount();
    renderIn('en', <AppShell navigation={[{ href: '/', label: 'Home' }]} preferences={prefs}>{list}</AppShell>);
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull();
  });

  it('the empty state shows an icon (hidden from assistive technology) above the title, explanation and first action; callers need no change', async () => {
    renderIn('en', <EmptyState title="No content yet" description="Drafts appear here." action={<button type="button">Create a draft</button>} />);
    expect(document.querySelector('.thy-empty__icon[aria-hidden="true"] svg')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'No content yet' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    renderIn('en', <EmptyState title="Plain" icon={false} />);
    expect(screen.getByRole('heading', { name: 'Plain' }).parentElement!.querySelector('.thy-empty__icon')).toBeNull();
  });
});
