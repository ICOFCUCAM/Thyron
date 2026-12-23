# Testing on real phones and tablets (M16)

Milestone M16 asks for "testing on real phones and tablets, including sign-in
from an installed app on iOS" (roadmap §2.2; ADR-0040 "not built yet"). The
automated suite emulates small screens in Chromium only
(`tests/e2e/specs/*/mobile.spec.ts`: reflow at 320 CSS px, target size,
orientation, right to left, the manifest, the offline shell). Emulation does
not run WebKit, iOS's installed-app mode, real keyboards, screen readers,
system font scaling, the switch to an authenticator app or a flaky mobile
network. This plan covers what only real devices show.

- [CHECKLIST.md](CHECKLIST.md): the cases to run on each device, with their IDs.
- [RESULTS-TEMPLATE.md](RESULTS-TEMPLATE.md): copy it per test round into
  `release-evidence/` (it is evidence for the release gates, with the device,
  the build and the result of every case).

**Synthetic data only.** Run against the hosted test site
(`infra/test-site`) or a staging deployment, with the synthetic test users. Never
sign in to production, never use a real person's account or data, and never
photograph a screen that shows anything but synthetic data.

## Scope

| Application | Devices | Why |
|---|---|---|
| Client portal (`apps/client-portal`) | phones and tablets, browser and installed | customers' main application, mobile-first (ADR-0040 §4) |
| Agency portal (`apps/agency-portal`) | phones and tablets, browser and installed | agencies work on the move too |
| Staff console (`apps/global-admin`) | one tablet, browser only | internal; reached only on THYRON's network, a tablet is the smallest screen staff use |

## Device matrix

Pick concrete models when the round is planned; the plan names classes, not
products, and no country. The first launch country (an open owner decision)
decides which models and network conditions matter most: add the devices most
used there. Each row is run on the current major OS version and the previous one
where the device supports it.

| ID | Class | Browser | Notes |
|---|---|---|---|
| DEV-IOS-PHONE | iPhone, small screen (about 375 CSS px wide) | Safari, and installed to the home screen | the installed-app sign-in cases (CHECKLIST §3) are mandatory here |
| DEV-IOS-PHONE-L | iPhone, large screen (about 430 CSS px) | Safari, installed | |
| DEV-IPAD | iPad | Safari, installed; split view | iPadOS may ask for the desktop site: check both |
| DEV-AND-PHONE | Android phone, mid or low range (about 360 CSS px, 4 GB memory or less) | Chrome, and installed | the slowest device of the round |
| DEV-AND-PHONE-2 | Android phone of another manufacturer | the manufacturer's browser and Chrome | manufacturers' browsers differ in install and storage |
| DEV-AND-TABLET | Android tablet | Chrome, installed | |

Every device runs at least one round in a right-to-left language (Arabic, with
the device's own language set to Arabic) and one with the largest system text
size.

## What needs particular care

### Sign-in from an installed app on iOS

The applications sign in with OpenID Connect, authorisation code and PKCE,
tokens in memory only (ADR-0038). Between the sign-in request and the identity
provider's answer, the PKCE verifier, the state and the nonce are kept in the
browser (never a token). Until M16 they were kept in `sessionStorage`. On iOS an
app added to the home screen runs in its own storage, apart from Safari's, and
the system may end it while the person is in another app (for example the
authenticator app, to read the one-time code); when it is opened again it starts
afresh and its `sessionStorage` is empty.

What changed in M16 (`packages/web-core/src/auth/oidc.ts`, tested in
`packages/web-core/test/auth.test.ts`):

- each sign-in in progress has its own record, named by its `state`, so two tabs,
  or the installed app and a tab, never overwrite each other's;
- an installed application (`display-mode: standalone`, or iOS's
  `navigator.standalone`) keeps the record in its own origin's `localStorage`,
  which survives the app being ended and relaunched; a browser tab keeps using
  `sessionStorage`; if the preferred storage is unusable (blocked, full) the other
  is used;
- the record is still single use, removed when the answer arrives and dropped
  after ten minutes, and it never holds a token. Tokens stay in memory.

What this cannot change, and the cases check: if the app is ended while the
identity provider's page is open, iOS reopens it at its start address, not at
the identity provider's page; the person then signs in again from the start (the
abandoned record expires). An app ended *after* the identity provider has
answered completes the sign-in when the answer arrives. Signing in in Safari
does not sign the installed app in (different storage), and a reload of the app
signs in again (tokens are in memory), silently where the identity provider's
session allows it.

These behaviours have not yet been seen on real devices: the cases in CHECKLIST
§3 are how they are confirmed or refuted. If a case fails, record the iOS
version and exactly where the flow left the app (a Safari sheet, Safari itself,
the app's start page); do not work around it by keeping tokens in storage,
which ADR-0038 forbids.

### Other areas

- **Right to left**: layout mirrored, icons that mean direction mirrored, numbers,
  dates and currency in the language's formats (`packages/web-core/src/locale`),
  mixed-direction text (an English name in Arabic text) readable.
- **Text size and zoom**: the largest system text size and 200% zoom keep every
  control usable without sideways scrolling (WCAG 1.4.4, 1.4.10).
- **Screen readers**: VoiceOver on iOS, TalkBack on Android: the sign-in, the menu,
  a table read as cards, a dialog, and the "sign in again with your second factor"
  step.
- **Network**: a slow or interrupted network while saving and while signing in; the
  offline shell (the service worker keeps only static files, never configuration,
  API answers or the sign-in callback).
- **Install and update**: installing, the icon and name, the splash colour, an
  update of the application while installed (the next start loads the new build).

## How to run a round

1. Plan the devices (matrix above) and record their exact models and versions in
   a copy of RESULTS-TEMPLATE.md.
2. Note the build under test (the commit each image was built from) and the
   test site's or staging's addresses.
3. Reset the synthetic users you will use (test site: the Keycloak administrator
   can reset a user's password and authenticator; see `infra/test-site/README.md`).
4. Run every case in CHECKLIST.md that applies to the device; mark pass, fail,
   blocked or not run, never a pass without having seen it.
5. File each failure as a defect with the case ID, the device and a screenshot or
   screen recording of synthetic data only.
6. Store the filled template under `release-evidence/` with the round's date.

## Tools

No device farm is chosen (an owner decision with the provider and launch country).
Physical devices are preferred; a cloud device service may be used for breadth, but
the installed-app cases (CHECKLIST §3) need a physical iPhone, because they depend
on the system ending and relaunching the app and on switching to the authenticator
app. Safari's Web Inspector (a Mac, the device connected) and Chrome's remote
debugging (`chrome://inspect`) show the console and storage: use them to confirm
that no token is in `localStorage`, `sessionStorage`, IndexedDB or cookies after
sign-in (case S-11).
