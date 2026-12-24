# @thyron/ui

The THYRON design system (M13): design tokens, a **provisional** theme, and accessible React components that work right to left. Review them in the gallery: `npm run gallery -w packages/ui` (English, French and Arabic, light and dark, high contrast, three example environments); `npm run build -w packages/ui` also writes the static gallery to `packages/ui/dist/gallery`.

## Use

```tsx
import '@thyron/ui/styles.css';
import { AppShell, ThyronProvider, AuthProvider, SignInButton } from '@thyron/ui';

<ThyronProvider locale={resolveLocale(...)} catalogues={appCatalogues}>
  <AuthProvider auth={auth}>
    <AppShell navigation={nav} actions={<SignInButton />}>…</AppShell>
  </AuthProvider>
</ThyronProvider>
```

`ThyronProvider` sets `lang` and `dir` on the document. Components take already-translated labels from the application and use the design system's catalogue (`src/messages/*.json`, keys `ui.*`) for their own words; applications merge their catalogues over it.

Components: `AppShell` (the command-centre shell, below), `Button`, `Link`, `TextField`, `TextArea`, `Select`, `Checkbox`, `RadioGroup`, `Switch`, `DateField` (order and digits of the locale), `Form` with `ErrorSummary` and `useFormErrors` (problem-detail field errors bound to fields), `Table` with sorting, `useCursorPagination` and cards on narrow screens (`TableReflowProvider`), `EmptyState`, `Badge`, `StatusTag` (every status value of the contract has a label), `Dialog`, `ToastProvider`/`useToast`, `Tabs`, `Breadcrumbs`, `Card`, `Spinner`, `Skeleton`, `ErrorBoundary` (shows the problem's code and request id), `ConfirmAction` (asks for a reason of at least 5 characters), `SignInButton`, `SignOutButton`.

## Application shell (M20)

```tsx
<AppShell
  product={t('app.brand.product')}            // the wordmark's second word (ShellBrand)
  sections={[{ id: 'home', items: [{ href: '/', label: t('app.nav.dashboard'), current: true, icon: 'dashboard', shortcut: 'd' }] },
             { id: 'comms', label: t('app.nav.group.communications'), items: [...] }]}
  navigationLabel={t('app.nav.label')}
  workspace={<WorkspaceSwitcher label={…} value={id} options={…} onChange={…} description={…} />}
  notifications={<NotificationCenter … />}
  user={{ name, role: t(`app.role.${role}`), detail: workspaceName }}
  languages={{ value, options, onChange }}
  preferences={createPreferenceStore({ app: 'client-portal', subject })}  // @thyron/web-core
  commands={[{ id: 'new', label: t('app.content.new'), group: 'action', href: '/content/new' }]}
  onNavigate={(href) => navigate(href)}
>…</AppShell>
```

- **Side navigation** (`SideNav`): the brand (`ShellBrand`: the wordmark in text; the logo replaces it when the brand is decided), the workspace switcher, section groups of links with a module icon (`ShellIcon`, names in `SHELL_ICONS`, lucide-react, decorative) and an accent inset bar on `aria-current="page"`. The foot button collapses it to icons (link names stay as accessible names and tooltips). The choice is remembered per person.
- **Top bar**: search (opens the palette; shows `Ctrl K` or `⌘ K`), the bell (`NotificationCenter`, unchanged behaviour, a badge with the unread count), and the **user menu** (`UserMenu`): name, role, language, theme (system / light / dark: sets `data-theme` on `<html>`, removed for system), density (comfortable / compact: sets `data-density`), keyboard shortcuts and sign out.
- **Preferences**: `useShellPreferences(store)` keeps `shell.nav`, `shell.theme`, `shell.density` (and the checklists) in the app's `PreferenceStore` from `@thyron/web-core` (`thyron.<app>.display.<subject>`; in memory when there is no subject or storage is refused). The design system itself never touches browser storage.
- **Command palette** (`CommandPalette`, Ctrl/⌘-K): the pages of the navigation (so only what the person may open), the app's `commands`, and safe actions (theme, density, language, shortcuts, sign out). ARIA combobox and listbox, grouped options, arrows / Page Up / Page Down / Ctrl+Home / Ctrl+End, Enter opens, Escape closes; focus is trapped and returns where it was; a live region announces the number of results. It searches pages and actions only: **records search arrives later** (there is no server-side search in the API yet).
- **Keyboard shortcuts** (`useShellShortcuts`, `ShortcutsSheet`): `g` then a navigation item's `shortcut` letter goes to that page (within 1.5 s), `?` shows the sheet, `/` opens search, Ctrl/⌘-K opens the palette. Single keys never fire while typing in a field, with a modifier, or while a modal dialog is open.
- **`PageHeader`**: breadcrumbs (from two crumbs), the page's one `h1` (focusable for route focus; `titleProps` for app hooks such as `data-page-title`), description, a primary action and other actions.
- **`readableCode` / `CodeLabel`**: an infrastructure code in plain language (`af-shared-1` → "Africa shared 1"), with the code itself in monospace and as the tooltip. Parts come from `ui.code.part.*`; an unknown code is shown as itself.
- **`FirstRunChecklist`**: a dismissible first-run checklist; each app passes the steps of the person's role (text in the app catalogue). Steps without a data source are ticked by the person; both the ticks and the dismissal are kept in the preference store.
- **`EmptyState`** takes an optional `icon` (a `ShellIconName`, or `false`); existing callers are unchanged.
- **`useFocusTrap(ref, active, { onEscape })`** is the trap the drawer and the palette use.
- New custom properties (each used with a fallback): `--thy-shell-nav-size` (16.5rem), `--thy-shell-nav-size-collapsed` (4.5rem), `--thy-shell-topbar-size` (4rem), `--thy-shell-elevation`. Styles: `src/components/shell.css` (logical properties only; right to left puts the navigation on the right and mirrors `thy-icon--directional` icons).
- The legacy props `navigation` (a flat list) and `actions` still work (the gallery uses them).

## Phones and tablets (mobile access, M15)

- `AppShell` turns its side navigation into a **drawer** below 48rem (phones, portrait tablets, or a window zoomed to 400 %), opened by the **Menu** button of the top bar (`aria-expanded`, `aria-controls`). The open drawer is a modal dialog: focus is trapped in it, the rest of the page is inert, Escape or the close button closes it and returns focus to the Menu button, and following a link, a change of current page or a wider window closes it.
- `Table` takes `reflow="scroll" | "cards"` (default `scroll`, or the nearest `TableReflowProvider`). `scroll` keeps the columns in a keyboard-scrollable region that never widens the page. `cards` turns each row into a card when the table itself is narrower than 36rem (a container query): each cell shows its column's name (from `data-label`, generated by the style sheet and kept out of the cell's text and the accessibility tree), sortable headers stay as buttons, and the table keeps explicit table roles for screen readers. A column whose header is not text can give `cardLabel`.
- Tokens: `--thy-safe-inline`, `--thy-safe-block-start` and `--thy-safe-block-end` (safe-area insets; the inline one is the same on both sides, so it is right in both directions), and `--thy-gutter`. On touch screens (`pointer: coarse`) controls, small buttons included, are 2.75rem high. Dialogs and toasts keep clear of the safe areas, and dialog buttons are full width on phones. Text is never enlarged by the browser on its own (`text-size-adjust`), and nothing disables zoom or fixes the orientation.
- `brand/`: the provisional install settings (`pwa.mjs`: name THYRON, colours from the provisional theme, checked by `test/pwa.test.ts`) and placeholder icons (`make-icons.py` writes them: a door-shaped shield on the provisional accent). Replace both when the owner decides the brand.
- The gallery shows the cards table next to the ordinary one; narrow the window to see both behaviours. `test/mobile.test.tsx` holds these rules; the narrow layout itself is checked in the browser by `tests/e2e/specs/*/mobile.spec.ts`.

## The theme is provisional

The palette and typography are open owner decisions ([docs/BRAND.md](../../docs/BRAND.md)). `src/themes/provisional.css` is a neutral stand-in. To replace it without touching components:

1. Copy `src/themes/provisional.css` to a new theme file and change the values of the `--thy-color-*`, `--thy-tone-*` and `--thy-font-*` properties (light and dark through `light-dark()`, and the high-contrast block, which appears twice: for `data-contrast="more"` and for `prefers-contrast: more`).
2. Load `@thyron/ui/base.css` (tokens and components, no theme) and the new theme, instead of `styles.css`.
3. Run the contrast test against it (`test/contrast.test.ts` reads the theme file): every pair in `src/themes/contrast-pairs.ts` must meet WCAG 2.2 AA (4.5:1 text, 3:1 components and focus; 7:1 text in high contrast).

Pages choose a scheme with `data-theme="light" | "dark"` (else the operating system), contrast with `data-contrast="more" | "standard"`, and motion with `data-motion="reduced" | "full"` (else `prefers-reduced-motion`).

## Rules the tests hold

axe-core finds no violations in any component in English, French and Arabic; every component renders right to left with no inline style; style sheets use logical properties only; no hard-coded user-facing text; no country, currency, language, time zone or region in `src/`; every catalogue key exists in English, and in French (Arabic is beta: missing keys are reported).
