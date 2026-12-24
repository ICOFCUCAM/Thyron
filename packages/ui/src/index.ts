// @thyron/ui: the THYRON design system. Import the styles once at the root
// of an application: `import '@thyron/ui/styles.css'` (the self-hosted IBM
// Plex fonts, tokens, the THYRON theme generated from docs/brand/palette.json,
// and components).

export { ThyronProvider, useI18n } from './i18n/ThyronProvider.js';
export type { I18n, ThyronProviderProps } from './i18n/ThyronProvider.js';
export { AuthProvider, useAuth, useOptionalAuth } from './i18n/auth.js';
export { uiCatalogues, uiCatalogueStatus } from './messages/index.js';
export { CONTRAST_PAIRS } from './themes/contrast-pairs.js';
export type { ContrastPair } from './themes/contrast-pairs.js';

export { AppShell, useShell, Wordmark } from './components/AppShell.js';
export type { AppShellProps, NavItem, NavSection } from './components/AppShell.js';
export { Badge, StatusTag, statusTone } from './components/Badge.js';
export type { Tone } from './components/Badge.js';
export { Breadcrumbs } from './components/Breadcrumbs.js';
export type { Crumb } from './components/Breadcrumbs.js';
export { Button } from './components/Button.js';
export type { ButtonProps, ButtonVariant } from './components/Button.js';
export { Card, Heading } from './components/Card.js';
export type { CardProps, HeadingLevel } from './components/Card.js';
export { ConfirmAction, REASON_MAX_LENGTH, REASON_MIN_LENGTH } from './components/ConfirmAction.js';
export type { ConfirmActionProps } from './components/ConfirmAction.js';
export { DateField, joinDate } from './components/DateField.js';
export type { DateFieldProps } from './components/DateField.js';
export { Dialog } from './components/Dialog.js';
export type { DialogProps } from './components/Dialog.js';
export { EmptyState } from './components/EmptyState.js';
export { ErrorBoundary } from './components/ErrorBoundary.js';
export type { ErrorBoundaryProps } from './components/ErrorBoundary.js';
export { Checkbox, RadioGroup, Select, Switch, TextArea, TextField } from './components/fields.js';
export type { CheckboxProps, FieldProps, RadioGroupProps, SelectOption, SelectProps, SwitchProps, TextAreaProps, TextFieldProps } from './components/fields.js';
export { ErrorSummary, Form, ProblemReference, useFormErrors, useProblemMessage } from './components/Form.js';
export type { ErrorSummaryProps, FormErrors, FormProps, SummaryItem } from './components/Form.js';
export { BRAND_NAME, LOGO_COLOURS, LogoLockup, LogoMark, LogoWordmark } from './components/Logo.js';
export type { LogoProps, LogoVariant } from './components/Logo.js';
export { ICON_STROKE_WIDTH, Icon, MODULE_ICONS, ModuleIcon } from './components/Icon.js';
export type { IconProps, ModuleKey } from './components/Icon.js';
export { Link } from './components/Link.js';
export type { LinkProps } from './components/Link.js';
export { Skeleton, Spinner } from './components/Spinner.js';
export { Table, TableReflowProvider, useCursorPagination } from './components/Table.js';
export type { Column, CursorPages, CursorPaginationState, SortDirection, SortState, TableProps, TableReflow } from './components/Table.js';
export { Tabs } from './components/Tabs.js';
export type { TabItem, TabsProps } from './components/Tabs.js';
export { ToastProvider, useToast } from './components/Toast.js';
export type { ToastOptions } from './components/Toast.js';
export { VisuallyHidden } from './components/util.js';
export { SignInButton, SignOutButton } from './components/SignIn.js';
export { NotificationCenter, NotificationPreferences, useNoticeTitle } from './components/Notifications.js';
export type { Notice, NoticePreference, NoticeSource, NoticeSummary, NotificationCenterProps } from './components/Notifications.js';

// Application shell (M20): side navigation, top bar, command palette, shortcuts, page header, codes, checklists
export { ShellBrand } from './components/ShellBrand.js';
export { WorkspaceSwitcher } from './components/SideNav.js';
export type { WorkspaceOption } from './components/SideNav.js';
export { initials, UserMenu } from './components/UserMenu.js';
export type { LanguageOption, ShellLanguages, ShellUser } from './components/UserMenu.js';
export { CommandPalette, fold, matchCommands, RECORDS_DELAY_MS } from './components/CommandPalette.js';
export type { CommandPaletteProps, PaletteCommand, PaletteRecords } from './components/CommandPalette.js';
export { CHORD_MS, isTyping, ShortcutsSheet, useShellShortcuts } from './components/Shortcuts.js';
export { DENSITY_CHOICES, THEME_CHOICES, useShellPreferences } from './components/shellPreferences.js';
export type { DensityChoice, ShellPreferences, ThemeChoice } from './components/shellPreferences.js';
export { SHELL_ICONS, ShellIcon } from './components/shellIcons.js';
export type { ShellIconName } from './components/shellIcons.js';
export { PageHeader } from './components/PageHeader.js';
export type { PageHeaderProps } from './components/PageHeader.js';
export { CodeLabel } from './components/CodeLabel.js';
export { readableCode } from './components/codes.js';
export type { ReadableCode } from './components/codes.js';
export { FirstRunChecklist } from './components/FirstRunChecklist.js';
export type { ChecklistStep } from './components/FirstRunChecklist.js';
export { useFocusTrap } from './components/useFocusTrap.js';
// Route-level code splitting and prefetching of likely next screens (M22)
export { lazyScreen, prefetchFor, routeMatches, useRoutePrefetch } from './routing/lazy.js';
export type { LazyScreen, PrefetchTable } from './routing/lazy.js';
// Charts and maps (M20): see README.md, "Charts".
export * from './charts/index.js';
