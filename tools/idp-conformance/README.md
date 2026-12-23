# Identity-provider conformance checker (`tools/idp-conformance`)

Checks a candidate production identity provider against [`docs/identity/requirements.md`](../../docs/identity/requirements.md) (IDP-01 to IDP-25) and reports pass or fail per check and per requirement. The product is an open owner decision; this tool decides nothing but whether a configuration meets the requirements.

It uses three sources:

- **what the provider publishes**: the discovery document and the key set of each realm (customers, staff);
- **how it answers** (with `--probe`): for each client listed, a correct authorisation request and requests it must refuse (no PKCE, PKCE `plain`, the implicit flow, a hybrid response with tokens, the password grant, an unregistered redirect address and a near-match of the registered one);
- **tokens an operator captured** by signing in as synthetic test people: each is judged by core-api's own verifier (`services/core-api/dist/auth/token-verifier.js`) with the core-api settings the deployment would use, read through core-api's `loadConfig`. So "the API refuses a token without the required factor" is decided by the API's code, not re-implemented here.

The report lists, per requirement, `pass`, `fail`, `automated part passed; evidence required` or `evidence required`, and names the evidence. Tokens are credentials: they are read from files, never written in the profile, and never appear in the report.

## Use

```bash
npm run build -w @thyron/core-api        # the checker loads core-api's compiled verifier
node tools/idp-conformance/src/cli.mjs --profile profile.json --probe --json report.json
```

Options: `--probe` sends the authorisation probes (to a staging copy; they create no account); `--evaluate-at issue` judges each token as at its issue time, for tokens captured more than a few minutes earlier (the expiry is then not what is tested); `--allow-loopback-http` accepts `http://127.0.0.1` addresses (tests only). Exit status 0 when no check failed, 1 when one did, 2 for a wrong profile or command. A provider's certificate from a private authority: `NODE_EXTRA_CA_CERTS=<ca.pem>`.

The profile (`examples/profile.example.json`, format `thyron.idp-conformance/1`) names, per realm: the issuer and audience; the clients to probe; `core_api`, the identity settings of core-api for that realm as environment strings (`OIDC_*` for customers, `PLATFORM_OIDC_*` for staff; the issuer, audience and key set come from the realm); the token files with what core-api must answer (`accepted`, `mfa_required`, or `invalid` for ID tokens, `"kind": "id_token"`); optionally `expect` (`verified_email`, `tenant_claim`), `access_token_max_seconds` (default 900) and `phishing_resistant_acr` (acr values the deployment counts as phishing-resistant).

Evidence the checker requires, per realm: at least one token from a full multi-factor sign-in (accepted) and one from a sign-in without the required factor (refused); for staff, also one with a second factor that is not phishing-resistant, such as a one-time code (refused). A correctly configured provider will not issue the weaker tokens through the production clients, so a staging copy has conformance clients with weaker flows (the Keycloak templates add them with `--conformance-clients`).

## Capturing tokens

```bash
node tools/idp-conformance/src/capture.mjs --issuer <issuer> --client-id thyron-conformance-full --out-dir tokens --name customer-otp
```

It listens on a loopback redirect (default `http://127.0.0.1:8976/auth/callback`, RFC 8252), prints the address to open in a browser, and after the sign-in exchanges the code with PKCE S256 and writes `<name>.access.jwt` and `<name>.id.jwt`, readable by the owner only. The refresh token is revoked at once. Delete the files when the check is recorded.

## Tests

```bash
cd tools/idp-conformance && npm test
```

Against a local mock provider (`test/mock-idp.mjs`, 127.0.0.1 only, keys in memory) that conforms unless told to fail in a named way (issuer mismatch, no S256, `alg: none`, no logout, private or symmetric keys, weak RSA, missing or repeated key ids, optional or plain PKCE, implicit flow, password grant, open or prefix redirects), with core-api's verifier: conforming providers pass; each fault fails the check it should; core-api refuses password-only tokens, one-time codes for staff configured for security keys, ID tokens and the other realm's tokens; acr-based assurance; rotated keys; captured tokens judged at their issue time; the command line; and that this list of requirements matches the document.

The run against a real product (Keycloak 26.4.5 with the production realm templates) is described in [`docs/identity/guide-keycloak.md`](../../docs/identity/guide-keycloak.md#what-was-verified).
