# Device test checklist (M16)

Run on each device of the round (see [README.md](README.md)); record results in a
copy of [RESULTS-TEMPLATE.md](RESULTS-TEMPLATE.md). Synthetic data and test users only.

Columns: **Where** says which devices run the case (all, iOS, Android, tablet,
installed = added to the home screen or installed from the browser). Every case
is run in the client portal; cases marked **A** in the agency portal as well, and
**S** in the staff console (tablet, browser only).

## 1. Install and start

| ID | Where | Case | Expected |
|---|---|---|---|
| I-01 | all | Open the application in the browser | It loads; no error in the console (remote inspector); the address is https |
| I-02 | installed, A | Install it (iOS: Share, Add to Home Screen; Android: Install app) | Icon and name THYRON (placeholders until the brand is decided), no browser address bar when opened |
| I-03 | installed, A | Open from the icon | Splash in the page colour, then the sign-in page or the application |
| I-04 | installed | Rotate the device on several screens | Portrait and landscape both work; nothing is cut off (no orientation lock) |
| I-05 | installed | Deploy a new build, close the app fully, open it again | The new build is loaded (its version or a visible change), no stale shell |
| I-06 | all | Turn on flight mode and open the application | The stored shell opens and says the service cannot be reached; nothing pretends to work |

## 2. Sign-in in the browser

| ID | Where | Case | Expected |
|---|---|---|---|
| S-01 | all, A, S | First sign-in of a test user: temporary password, set up the authenticator, new password | The application, then once "sign in again with your second factor"; then signed in |
| S-02 | all, A, S | Sign out, sign in with password and one-time code | Signed in; the right name shown |
| S-03 | all | Wrong one-time code, then the right one | Refused with a readable message, then signed in |
| S-04 | all | Leave the identity provider's page open for more than 10 minutes, then sign in | A readable message and a way to sign in again (the sign-in record lasts 10 minutes); no blank or raw error page |
| S-05 | all | Start sign-in in two tabs, complete the second, then the first | Both tabs end signed in (each tab its own sign-in) |
| S-06 | all | Reload a signed-in page | Signs in again, silently if the identity provider's session is still open (tokens are in memory) |
| S-07 | all | Keep a session open past the access token's life (the identity provider's setting), then act | Renewed without a prompt |
| S-08 | all | An action that asks for a fresh second factor (`auth.mfa_required`) | "Sign in again with your second factor", then the action works |
| S-09 | all | Sign out | Back at the start; Back button does not show signed-in content; signing in asks for the password again |
| S-10 | all | Sign in in the device's own language (set to Arabic) | The identity provider's pages and the application are in Arabic, right to left |
| S-11 | all (inspector) | After sign-in, inspect localStorage, sessionStorage, IndexedDB and cookies of the application's origin | No access, refresh or ID token anywhere; at most a sign-in record named `thyron.oidc.pending.<state>` while a sign-in is in progress, none afterwards |

## 3. Sign-in from an installed app on iOS (mandatory on DEV-IOS-PHONE)

| ID | Where | Case | Expected |
|---|---|---|---|
| P-01 | iOS installed | Open the installed app and sign in, the authenticator on another device | The identity provider's page opens inside the app (note whether a Safari sheet appears); after the code, back in the app, signed in |
| P-02 | iOS installed | Sign in with the authenticator app **on the same phone**: switch to it, copy the code, switch back | Signed in. Note if the app was reloaded on return |
| P-03 | iOS installed | As P-02, but wait about a minute in the authenticator app (or open several other apps) before returning | Either signed in, or the app restarts at its start page and the person signs in again from the start; never an error page, never stuck |
| P-04 | iOS installed | On the identity provider's page, end the app from the app switcher, open it again | Starts at the sign-in page; signing in again works |
| P-05 | iOS installed | Sign in in Safari first, then open the installed app | The app asks to sign in (its own storage): expected, record it |
| P-06 | iOS installed | Sign out in the app | Signed out; the identity provider's page or the start page shown in the app, not in Safari |
| P-07 | iOS installed | Close and reopen the app while signed in | Signs in again, silently where the identity provider's session allows |
| P-08 | iOS installed | S-11 on the installed app (Web Inspector) | As S-11 |
| P-09 | Android installed | P-01, P-02 and P-04 on Android | As on iOS; note whether the identity provider opens in a custom tab |

## 4. Layout, input and reading

| ID | Where | Case | Expected |
|---|---|---|---|
| L-01 | all, A | Every main screen in portrait | No sideways scrolling; menu folds into a Menu button on phones |
| L-02 | tablet, A, S | Every main screen in landscape | Navigation in line, no Menu button |
| L-03 | all | Tables (content list, publishing jobs) | Read as cards on phones, every field reachable |
| L-04 | all | Forms: type with the on-screen keyboard (create a draft, a review comment) | The field stays visible above the keyboard; the right keyboard type for e-mail and numbers; nothing hidden behind the notch or the home indicator (safe areas) |
| L-05 | all | Largest system text size | Text grows; no overlap or cut-off; every control usable |
| L-06 | all | Pinch zoom to 200% | Allowed; content reflows |
| L-07 | all | Touch every control on a screen | Each target is easy to hit (at least 24 by 24 CSS px, WCAG 2.5.8) |
| L-08 | all | Dark mode on | Readable, the THYRON theme's dark colours (Ink surfaces, Aurum primary button) |

## 5. Right to left (Arabic)

| ID | Where | Case | Expected |
|---|---|---|---|
| R-01 | all, A | Switch the application's language to Arabic | Whole layout mirrored: menu, cards, dialogs, back and forward arrows |
| R-02 | all | Dates, numbers and amounts | In the language's formats, the time zone and currency the account's settings give (no default country) |
| R-03 | all | A list mixing Arabic and Latin names | Each name reads correctly; punctuation on the right side |
| R-04 | all | Type Arabic in a form, then Latin, then digits | The cursor and text direction follow what is typed |
| R-05 | installed | R-01 in the installed app | As in the browser |

## 6. Assistive technology

| ID | Where | Case | Expected |
|---|---|---|---|
| T-01 | iOS | VoiceOver: sign in, open the menu, read a card, open and close a dialog | Every control named; focus moves into the dialog and back; no trap |
| T-02 | Android | TalkBack: as T-01 | As T-01 |
| T-03 | all | A hardware keyboard on a tablet: Tab through a screen | Visible focus everywhere, logical order |
| T-04 | iOS, Android | T-01 in Arabic | Read in Arabic, in the right order |

## 7. Network and robustness

| ID | Where | Case | Expected |
|---|---|---|---|
| N-01 | all | Slow network (throttled, or a weak signal), load the main screens | Loading states, no blank screen; nothing sent twice |
| N-02 | all | Drop the network while saving a draft, then restore it | A clear error; saving again works; no duplicate |
| N-03 | all | Drop the network on the identity provider's page, restore, continue | Sign-in completes or restarts cleanly |
| N-04 | all | Put the app in the background for 30 minutes, come back | Renews or asks to sign in; no stale data shown as current |
| N-05 | DEV-AND-PHONE | Use the application for 15 minutes on the slowest device | Responsive; no crash or reload |
