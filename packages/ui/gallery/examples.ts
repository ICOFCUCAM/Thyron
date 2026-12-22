// Example national environments for the gallery: sample data only, to show
// that nothing is fixed to one country. The applications get theirs from the API.
import type { LanguagePack, NationalLocaleSettings } from '@thyron/web-core';

export const EXAMPLE_PACKS: LanguagePack[] = [
  { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' },
];

export const EXAMPLE_ENVIRONMENTS: Record<string, NationalLocaleSettings> = {
  accra: { defaultLanguage: 'en', additionalLanguages: ['fr', 'ar'], timeZones: ['Africa/Accra'], currency: 'GHS' },
  paris: { defaultLanguage: 'fr', additionalLanguages: ['en', 'ar'], timeZones: ['Europe/Paris'], currency: 'EUR' },
  dubai: { defaultLanguage: 'ar', additionalLanguages: ['en', 'fr'], timeZones: ['Asia/Dubai'], currency: 'AED' },
};
