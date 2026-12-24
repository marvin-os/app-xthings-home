# Follow-ups — `marvin-os/app-xthings-home`

Things this bundle cannot finish on its own, in priority order.

1. **core: register OAuth provider `xthingshome` in the broker** (authorize
   `https://oauth.u-tec.com/authorize`, token `https://oauth.u-tec.com/token`,
   scope `openapi`, form-encoded code / refresh grants, **wrapped token
   response under `data`** — `data.access_token`, `data.refresh_token`,
   `data.expires_in`; refresh token may rotate). None of the OAuth
   precedents in `marvin-os/marvin` `apps/` (dropbox-sign, github, shopify,
   amazon-seller-central, google-*, quickbooks, azure) declare provider
   endpoints in the bundle — `setup.oauth[]` only carries `name`, `provider`,
   `scopes`, `clientResolution`, `credentialSetupGuide`; the authorize /
   token URLs live in core. The endpoints are therefore recorded in
   `skills/xthings-home/marvinos-manifest.json` →
   `setup.oauth[0].providerConfig` (informational) until core picks them up.
   Until then the **Sign-in method does not work**; the advanced
   refresh-token method (route 2, `loginExchange`) is the only working path.
   Also note: the U-tec doc shows `client_secret` on the authorize URL; the
   bundle deliberately does not (standard code flow, community-confirmed).
2. **core: confirm two routes on the same `baseUrl` with different auth
   types** (`oauth` + `loginExchange`, both `https://api.u-tec.com`). No
   in-tree precedent mixes auth types on one host (tray / swap / unit repeat
   a host only with the *same* auth type). If the skill-manifest schema or
   mbx-proxy's host matcher rejects it, drop route 2 from the manifest and
   keep the advanced method documented in the recipe + README only.
3. **core: `providerConfig` is an unknown key on `setup.oauth[]`** — if the
   manifest schema is strict, move it to a comment / this file.
4. **Refresh-token rotation (advanced method).** If U-tec rotates the
   refresh token on every refresh, the vaulted one goes stale after the first
   proxy exchange and the user must re-run `auth-helper` + Reconnect. The
   loginExchange block has no way to persist a rotated refresh token
   (`refreshTokenPath` write-back) — a proxy feature request if the rotation
   is confirmed in practice.
5. **Warehouse sync: none.** The API is POST-only (single `/action`
   endpoint) and the declared engine is GET-only, so `dataSources: []` and
   no `sources/`. Options: (a) a scheduled MarvinOS workflow that runs
   `xthings-home status` every N minutes and lands rows in a `lock_status`
   table; (b) once MarvinOS exposes a webhook receiver for external apps,
   point `xthings-home webhook set` at it for state-change events
   (unreliable per community reports — keep polling as the backstop);
   (c) core support for `method: POST` + static `body` in declared sources.
6. **Verify against a real account** (no U-tec client was available while
   building): `st.lockUser get` response shape (`devices[].user` vs
   `users[]` — the CLI accepts both), whether Discovery carries
   `capabilities[]`, the exact `lockUser` user types seen in `list`
   (doc: 0 normal / 2 temporary / 3 admin; community: 1 = owner), and
   whether `password` must be a string (community) or an integer (doc) —
   the CLI sends a string to keep leading zeros.
7. **Bridge UB01 / Air Portal** limitation is community-confirmed, not
   official — re-check when U-tec documents it.
