import { FALLBACK_LANGUAGE } from '@thyron/web-core';

/** Minor units of a currency (ISO 4217), from the platform's own number formatting. */
export function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat(FALLBACK_LANGUAGE, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

/** An amount typed in major units ("1250.50") as minor units, for a currency. */
export function toMinor(text: string, currency: string): number | null {
  const s = text.trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d+)?$/.test(s)) return null;
  const digits = minorDigits(currency);
  const [whole, frac = ''] = s.split(/[.,]/);
  if (frac.length > digits) return null;
  return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0') || 0);
}

/** An ISO 4217 code typed by a person. */
export const isCurrency = (s: string) => /^[A-Z]{3}$/.test(s);

/** A share (0–1) as a whole percentage string for display, or null. */
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * 1000) / 10);
