/**
 * The THYRON brand in the site's header, footer and multilingual pages: today
 * the wordmark as text, with the tagline. This is the one place the brand is
 * drawn, so the logo (docs/brand/logo) can replace the text here alone.
 * The tagline stays in English in every language and is marked as English.
 */
export function SiteBrand(props: { href?: string; tagline: string; taglineLang?: string; variant?: 'header' | 'footer' }) {
  const variant = props.variant ?? 'header';
  const inner = (
    <>
      <span className="wordmark-name" translate="no">THYRON</span>
      <span className="wordmark-tagline" lang={props.taglineLang}>{props.tagline}</span>
    </>
  );
  return props.href
    ? <a className={`wordmark wordmark-${variant}`} href={props.href}>{inner}</a>
    : <p className={`wordmark wordmark-${variant}`}>{inner}</p>;
}
