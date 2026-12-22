import { useAuth } from '../i18n/auth.js';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Button, type ButtonProps } from './Button.js';

function currentPath(): string {
  return typeof location === 'undefined' ? '/' : location.pathname + location.search;
}

/**
 * The "Sign in" button (catalogue key `ui.auth.signIn`): starts the OIDC sign-in
 * and comes back to the current page, in the user's language. `stepUp` asks
 * again with multi-factor authentication, after `auth.mfa_required`.
 */
export function SignInButton({ stepUp = false, variant = 'primary', ...rest }: Omit<ButtonProps, 'onClick' | 'children'> & { stepUp?: boolean }) {
  const { auth, state } = useAuth();
  const { t, locale } = useI18n();
  return (
    <Button
      {...rest}
      variant={variant}
      loading={state.status === 'redirecting'}
      onClick={() => void auth.signIn({ returnTo: currentPath(), stepUp, uiLocales: [locale.language] })}
    >
      {t(stepUp ? 'ui.auth.signInAgainMfa' : 'ui.auth.signIn')}
    </Button>
  );
}

/** The "Sign out" button: forgets the tokens and ends the identity provider session. */
export function SignOutButton({ variant = 'ghost', ...rest }: Omit<ButtonProps, 'onClick' | 'children'>) {
  const { auth } = useAuth();
  const { t } = useI18n();
  return <Button {...rest} variant={variant} onClick={() => void auth.signOut()}>{t('ui.auth.signOut')}</Button>;
}
