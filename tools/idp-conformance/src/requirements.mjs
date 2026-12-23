/**
 * The identity-provider requirements (docs/identity/requirements.md), in the
 * order of that document. Each one says whether the checker decides it
 * (`automated`), decides part of it (`partly`) or needs evidence from the
 * operator (`evidence`), and what that evidence is. The document and this
 * list are kept in step by a test (test/requirements.test.mjs).
 */
export const REQUIREMENTS = [
  { id: 'IDP-01', level: 'must', check: 'automated', title: 'OpenID Connect discovery at the exact issuer, over HTTPS' },
  { id: 'IDP-02', level: 'must', check: 'automated', title: 'Authorisation code flow with PKCE S256 only; no implicit or password grant' },
  { id: 'IDP-03', level: 'must', check: 'partly', title: 'Exact redirect and post-logout addresses per client',
    evidence: 'Each client\'s registered redirect and post-logout addresses (a screenshot or export of the client settings): exact addresses, no wildcards.' },
  { id: 'IDP-04', level: 'must', check: 'evidence', title: 'Public clients for the browser applications; service accounts without shared secrets',
    evidence: 'Client settings: the client portal, agency portal and staff console are public clients (no secret); a service account (deployment reporter) uses a private key (private_key_jwt) or mutual TLS.' },
  { id: 'IDP-05', level: 'must', check: 'automated', title: 'Access tokens for the API audience; ID tokens never accepted by the API' },
  { id: 'IDP-06', level: 'must', check: 'automated', title: 'Signed JWT access tokens with an asymmetric algorithm from the API\'s allowlist' },
  { id: 'IDP-07', level: 'must', check: 'automated', title: 'A published key set: key ids, strong keys, no private or symmetric keys' },
  { id: 'IDP-08', level: 'must', check: 'evidence', title: 'Signing-key rotation without downtime, and emergency revocation',
    evidence: 'The rotation procedure: a new key is published before it signs, the old one stays published until the tokens it signed have expired; how a compromised key is withdrawn and how fast.' },
  { id: 'IDP-09', level: 'must', check: 'partly', title: 'Claims: stable subject, verified e-mail, sign-in time, optional tenant',
    evidence: 'The product\'s statement that `sub` is never reassigned to another person and does not change when the e-mail address or name changes.' },
  { id: 'IDP-10', level: 'must', check: 'partly', title: 'Token and session lifetimes',
    evidence: 'Session settings: idle and absolute timeouts (customers 30 min and 12 h; staff 15 min and 12 h, NFR-SE-10), refresh-token lifetime bound to the session.' },
  { id: 'IDP-11', level: 'must', check: 'automated', title: 'Multi-factor sign-in for every person, reported in amr or acr, refused by the API without it' },
  { id: 'IDP-12', level: 'must', check: 'partly', title: 'Phishing-resistant factors: offered to customers, required for staff',
    evidence: 'That customers can enrol a security key or passkey (WebAuthn); for staff, that no other second factor can be enrolled or used.' },
  { id: 'IDP-13', level: 'must', check: 'partly', title: 'Step-up: prompt=login, max_age and acr_values honoured',
    evidence: 'A sign-in with prompt=login asks for every factor again and gives a new auth_time; the requested acr_values are met or refused, never ignored.' },
  { id: 'IDP-14', level: 'must', check: 'evidence', title: 'Protection against password guessing, credential stuffing and enrolment abuse',
    evidence: 'Lockout or back-off settings, rate limits on sign-in, recovery and enrolment, the password policy (length at least 12, breached-password check where the product has one) and sign-in anomaly alerts.' },
  { id: 'IDP-15', level: 'must', check: 'automated', title: 'Sign-out: RP-initiated logout, and refresh-token revocation' },
  { id: 'IDP-16', level: 'must', check: 'partly', title: 'Refresh tokens for public clients only with rotation and reuse detection',
    evidence: 'Refresh tokens are rotated on every use and a reused one ends the whole session (or the product issues none to public clients).' },
  { id: 'IDP-17', level: 'must', check: 'evidence', title: 'Account recovery that never bypasses the second factor',
    evidence: 'The recovery procedures for customers and staff: an e-mail link alone never resets or removes the second factor; a lost factor is replaced only after identity verification, by a second person for staff; every recovery is audited and notified to the person.' },
  { id: 'IDP-18', level: 'must', check: 'evidence', title: 'Provisioning and prompt deprovisioning',
    evidence: 'How accounts are created (invitation with a verified e-mail address, or administrator provisioning), and that disabling an account ends its sessions and refresh tokens; staff leavers disabled the same day in the identity provider and in global.platform_operators.' },
  { id: 'IDP-19', level: 'must', check: 'partly', title: 'Staff and customers kept apart',
    evidence: 'Separate administration: no customer-realm administrator can manage staff identities; the staff identity provider is not offered on customer sign-in pages.' },
  { id: 'IDP-20', level: 'must', check: 'evidence', title: 'Administration of the identity provider',
    evidence: 'Administrator accounts sign in with phishing-resistant factors, are few and named, use just-in-time elevation where the product has it (NFR-SE-09), and every administrative action is in the audit export; the administration interface is not reachable from the public internet.' },
  { id: 'IDP-21', level: 'must', check: 'evidence', title: 'Residency of identity data per country',
    evidence: 'Where the identity data (accounts, credentials, sessions, logs, backups) is stored and processed for each national environment served, the sub-processors, and that these places are among those the environment\'s data residency settings allow.' },
  { id: 'IDP-22', level: 'must', check: 'evidence', title: 'Audit export',
    evidence: 'A sample of the exported events (sign-in, failure, factor enrolment and removal, recovery, account and administrative changes) in a machine-readable form, with times from a synchronised clock, delivered to the deployment\'s log pipeline and kept for the deployment\'s retention period.' },
  { id: 'IDP-23', level: 'should', check: 'evidence', title: 'Availability, clock and key publication',
    evidence: 'The availability commitment (at least the API\'s), clock synchronisation, and that discovery and the key set are cacheable so tokens already issued keep working through a short outage.' },
  { id: 'IDP-24', level: 'must', check: 'evidence', title: 'Languages and scripts',
    evidence: 'Sign-in, enrolment and recovery pages in the launch country\'s languages, ui_locales honoured, right-to-left scripts displayed correctly.' },
  { id: 'IDP-25', level: 'should', check: 'evidence', title: 'Standards conformance and security maintenance',
    evidence: 'OpenID certification (or test results) for the profiles used, the vendor\'s or project\'s security advisory process, and the patching commitment (NFR-SE-05).' },
];

export const REQUIREMENT_IDS = new Set(REQUIREMENTS.map((r) => r.id));
