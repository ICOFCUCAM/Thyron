// @thyron/web-core: the browser foundation of the THYRON applications.
// No React here; the React bindings are in @thyron/ui.

// API client, typed from packages/contracts/openapi/thyron-api-v1.yaml
export { createApiClient, deviceId, operationInfo } from './api/client.js';
export type { ApiClient, ApiClientOptions, ApiLogEvent, ApiLogger, RetryPolicy } from './api/client.js';
export { ApiError, CLIENT_ERROR_CODES, isApiError, isMfaRequired, problemToError } from './api/errors.js';
export type { FieldError, Problem } from './api/errors.js';
export type { ApiResponse, BinaryBody, CommonRequestOptions, ItemOf, Meta, Method, Operation, Page, PaginatedPaths, PathsWith, RequestOptions, ResponseData } from './api/types.js';
export type { OperationInfo } from './api/operation-info.js';
export { CONTRACT_VERSION, OPERATIONS, STATUS_VALUES } from './api/generated/operations.js';
export type { StatusValue } from './api/generated/operations.js';
export type { components, operations, paths } from './api/generated/schema.js';

// Runtime configuration and sign-in
export { loadRuntimeConfig, parseRuntimeConfig, RUNTIME_CONFIG_PATH, RuntimeConfigError } from './config/runtime-config.js';
export type { RuntimeConfig } from './config/runtime-config.js';
export { chooseTransientStorage, createAuth, isStandaloneDisplay, safeReturnPath } from './auth/oidc.js';
export type { Auth, AuthDeps, AuthError, AuthState, AuthStatus, AuthUser, SignInOptions, TransientStorage, TransientStorageEnvironment } from './auth/oidc.js';

// Locale, formatting and messages
export { directionOf, FALLBACK_LANGUAGE, isValidTimeZone, matchLanguage, resolveLocale, settingsFromPackage } from './locale/resolve.js';
export type { LanguagePack, LocaleContext, LocaleInputs, NationalLocaleSettings, OfferedLanguage, TextDirection } from './locale/resolve.js';
export { createFormatters, dateFieldOrder, normaliseDigits } from './locale/format.js';
export type { DateFields, DateInput, DateStyle, Formatters } from './locale/format.js';
export { compareCatalogues, createTranslator, mergeCatalogues } from './locale/messages.js';
export type { Catalogue, CatalogueReport, Catalogues, MessageValues, Translator, TranslatorOptions } from './locale/messages.js';

// Installable application (mobile access): the shell service worker
export { registerShellWorker } from './pwa/register.js';
export { givePushText, pushSupported, subscribePush, unsubscribePush, type PushRegistration } from './pwa/push.js';

// Display preferences of the application shell (side navigation, theme, density); never tokens
export { createPreferenceStore, memoryPreferenceStore, PREFERENCE_KEY, PREFERENCE_KEYS_MAX, PREFERENCE_VALUE_MAX } from './preferences/store.js';
export type { PreferenceStore, PreferenceStoreOptions } from './preferences/store.js';

// THYRON's own page-speed beacon (M22): off unless the runtime configuration says `rum: true`; never with Do Not Track or GPC
export { beaconUrl, reportRouteTiming, ROUTE_BEACONS_MAX, startPageSpeed, trackingRefused } from './rum/page-speed.js';
export type { PageSpeedBeacon, PageSpeedOptions, RumApp } from './rum/page-speed.js';
