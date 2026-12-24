import { LogoLockup } from '@thyron/ui/logo';

/**
 * The THYRON brand in the site's header, footer and multilingual pages: the
 * logo lockup on dark (D-41, docs/brand/logo), with the tagline. This is the
 * one place the brand is drawn.
 * The tagline stays in English in every language and is marked as English.
 */
export function SiteBrand(props: { href?: string; tagline: string; taglineLang?: string; variant?: 'header' | 'footer' }) {
  const variant = props.variant ?? 'header';
  const inner = (
    <>
      <LogoLockup variant="on-dark" height={props.variant === 'footer' ? 28 : 34} className="wordmark-name" />
      <span className="wordmark-tagline" lang={props.taglineLang}>{props.tagline}</span>
    </>
  );
  return props.href
    ? <a className={`wordmark wordmark-${variant}`} href={props.href}>{inner}</a>
    : <p className={`wordmark wordmark-${variant}`}>{inner}</p>;
}
