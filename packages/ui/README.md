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

Components: `AppShell` (skip link, banner, navigation, main), `Button`, `Link`, `TextField`, `TextArea`, `Select`, `Checkbox`, `RadioGroup`, `Switch`, `DateField` (order and digits of the locale), `Form` with `ErrorSummary` and `useFormErrors` (problem-detail field errors bound to fields), `Table` with sorting and `useCursorPagination`, `EmptyState`, `Badge`, `StatusTag` (every status value of the contract has a label), `Dialog`, `ToastProvider`/`useToast`, `Tabs`, `Breadcrumbs`, `Card`, `Spinner`, `Skeleton`, `ErrorBoundary` (shows the problem's code and request id), `ConfirmAction` (asks for a reason of at least 5 characters), `SignInButton`, `SignOutButton`.

## The theme is provisional

The palette and typography are open owner decisions ([docs/BRAND.md](../../docs/BRAND.md)). `src/themes/provisional.css` is a neutral stand-in. To replace it without touching components:

1. Copy `src/themes/provisional.css` to a new theme file and change the values of the `--thy-color-*`, `--thy-tone-*` and `--thy-font-*` properties (light and dark through `light-dark()`, and the high-contrast block, which appears twice: for `data-contrast="more"` and for `prefers-contrast: more`).
2. Load `@thyron/ui/base.css` (tokens and components, no theme) and the new theme, instead of `styles.css`.
3. Run the contrast test against it (`test/contrast.test.ts` reads the theme file): every pair in `src/themes/contrast-pairs.ts` must meet WCAG 2.2 AA (4.5:1 text, 3:1 components and focus; 7:1 text in high contrast).

Pages choose a scheme with `data-theme="light" | "dark"` (else the operating system), contrast with `data-contrast="more" | "standard"`, and motion with `data-motion="reduced" | "full"` (else `prefers-reduced-motion`).

## Rules the tests hold

axe-core finds no violations in any component in English, French and Arabic; every component renders right to left with no inline style; style sheets use logical properties only; no hard-coded user-facing text; no country, currency, language, time zone or region in `src/`; every catalogue key exists in English, and in French (Arabic is beta: missing keys are reported).
