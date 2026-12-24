# Xthings Home (U-tec ULTRALOQ) App for MarvinOS

Connect U-tec **ULTRALOQ** smart locks — the ones managed in the **Xthings
Home** app (formerly *U home* / *U-tec*) — to MarvinOS through U-tec's
[U Home OpenAPI](https://doc.api.u-tec.com/): the `xthings-home` skill, a
dependency-free Node CLI (`skills/xthings-home/xthings-home.js`), plus a
connection recipe with two auth methods. No warehouse sync (see below).

Built for ShipCalm (Greg Moser) as the first install; generic so anyone with
an Xthings Home account can install it.

> **Read this first — which locks work.** The OpenAPI only exposes locks
> that have **their own Wi-Fi** (U-Bolt WiFi / U-Bolt Pro WiFi, Bolt-F,
> Latch, U-Tec Lever WiFi, …). Locks paired through the **Ultraloq Bridge
> UB01** (the Wi-Fi bridge for Bluetooth-only models) and Air Portal devices
> **do not appear** in device discovery — community-confirmed, not
> officially documented. If a lock is missing from `xthings-home devices`,
> it is bridge-paired (or was not ticked when OpenAPI was activated in the
> app); it is not a connection problem.

## What it covers

- **Reads (live, agent-driven):** the connected account (`me`), every
  device the OpenAPI client was granted (`devices` — id/MAC, name, model,
  handle type), lock state for all locks or given ids (`status` —
  `Locked | Unlocked | Jammed | Unknown`, working mode `normal | passage |
  locked`, door `Open | Closed` on locks with a door sensor, battery level
  **1–5**, online), the PIN-code users on a lock with their schedules
  (`users`, `user`). Output `json | table | csv`.
- **Writes (gated behind `--allow-write`; `lock`, `unlock`, `mode` and
  `delete-user` also need `--confirm`):** lock / unlock a door, set the
  working mode, add / update / delete PIN-code users with a date range,
  weekdays, a daily time window and a use limit, register a notification
  webhook URL, and a generic capability `command` passthrough for the
  non-lock devices U-tec also exposes (dimmers, switches, lights).
- **Deliberately not possible** — see
  [What the API cannot do](#what-the-api-cannot-do).

Auth is an **OAuth2 access token** from the user's **own** U-tec OpenAPI
client (U-tec issues credentials per user, free, from inside the app; there
is no MarvinOS-platform client). On the wire `mbx-proxy` injects the real
`Authorization: Bearer <token>`; the CLI sends `Authorization: Bearer
proxy-internal` and never handles a credential.

## Layout

The root of this repository is laid out exactly like an in-tree
`apps/<slug>/` directory in [`marvin-os/marvin`](https://github.com/marvin-os/marvin)
(see `apps/README.md` there for the contract):

```
app-manifest.json                          # app metadata (slug xthingshome), OAuth + API_KEY auth methods, dataSources: []
skills/xthings-home/
├── SKILL.md                               # agent instructions (YAML frontmatter)
├── marvinos-manifest.json                 # setup.oauth[] (own client) + setup.secrets (advanced) + routes[] + requiredConnections
└── xthings-home.js                        # the CLI (+ local-only auth-helper)
connections/xthingshome/
└── marvinos-connection.json               # connection recipe: oauth2 method (primary) + api_key "advanced" method
FOLLOW-UPS.md                              # what core still has to do (OAuth provider registration first)
```

Everything else (`scripts/`, `tests/`, `.github/`, `package.json`, this
README, `LICENSE`) is repo tooling and is not part of the app bundle.

**Naming:** the app / provider identity may not contain a hyphen
(`^[a-z][a-z0-9]{0,62}$`), so the app slug, `providerKey`, OAuth client
name and provider are all **`xthingshome`** while the skill keeps the
kebab-case name **`xthings-home`**. `scripts/validate.js` carries that one
mapping (`SKILL_FOR_SLUG`). OAuth secrets are therefore
`app:xthingshome:oauth:xthingshome:{client_id,client_secret,token}`.

## The U Home OpenAPI in one paragraph

One endpoint: `POST https://api.u-tec.com/action`, JSON body
`{header: {namespace, name, messageId (uuid v4), payloadVersion: "1"},
payload}`. Namespaces: `Uhome.User` (`Get`, `Logout`), `Uhome.Configure`
(`Set` — notification URL), `Uhome.Device` (`Discovery`, `Query`,
`Command`). Commands are capability-based (`st.lock` `lock | unlock |
setMode`, `st.lockUser` `list | get | add | update | delete`, `st.switch`,
`st.switchLevel`); state comes back as `payload.devices[].states[]
{capability, name, value}`. Writes answer `st.deferredResponse {seconds}` —
the lock acts asynchronously, the CLI waits (≤ 10 s) and re-reads. Errors
are usually **HTTP 200** with `payload.error {code, message}`
(`INVALID_TOKEN` = reconnect) or per-device `payload.devices[].error`
(`DEVICE_OFFLINE` — the command is **not** replayed when the lock comes
back). No published rate limit: the CLI spaces calls ≥ 1 s apart; poll
`status` no more often than every 10 s. Cloud-only.

## Connecting

### Method 1 — Sign in with Xthings Home (your own OpenAPI client) — preferred

1. Update the **Xthings Home** app to **3.5.5 or newer** and sign in with the
   account that owns the locks.
2. In MarvinOS open the **Xthings Home App page → Connect → "use my own
   OAuth client"** and copy the **Authorization callback URL** it shows.
3. In the app: **My Account → OpenAPI → Activate**. Choose the role and tick
   the devices (locks) Marvin may see and control. Set the **Redirect URI**
   to the callback URL from step 2 (exact match) and save.
4. Copy the **Client ID** and **Client Secret** (support:
   developer@xthings.com), paste them into the MarvinOS App page and Save.
5. Click **Connect**, sign in to U-tec in the popup and approve the
   `openapi` scope. Press **Test** (`POST /action` with `Uhome.User Get` →
   200 + `payload.user`).

> **Status:** this method needs the MarvinOS OAuth broker to know the
> `xthingshome` provider (authorize / token URLs, wrapped token response).
> That registration lives in core, not in this bundle — see
> [FOLLOW-UPS.md](FOLLOW-UPS.md) #1. Until it lands, use Method 2.

### Method 2 — Advanced: Client ID + Client Secret + refresh token

Works without a broker provider: MarvinOS vaults the three values and
`mbx-proxy` exchanges the refresh token for an access token
(`grant_type=refresh_token` at `https://oauth.u-tec.com/token`, token read
from the wrapped response at `data.access_token`) on every run.

1. Activate OpenAPI in the app as above, but set the Redirect URI to
   `http://localhost:8765/callback`.
2. **On your own computer** (Node 18+, this repo checked out — never inside
   the MarvinOS sandbox; the helper refuses to run there):
   ```bash
   node skills/xthings-home/xthings-home.js auth-helper \
        --client-id <id> --client-secret <secret> --redirect-uri http://localhost:8765/callback
   ```
   It starts a localhost listener, prints the authorize URL, receives the
   code, exchanges it and prints the **refresh token** once ("paste this
   into the Connect form"). Nothing is stored.
3. Xthings Home App page → **Connect → Advanced**: paste Client ID, Client
   Secret and the refresh token → Save → Test.

Caveat: if U-tec **rotates the refresh token** on use, the vaulted one goes
stale and calls start failing with `INVALID_TOKEN` — re-run `auth-helper`
and Reconnect. Method 1 is preferred for that reason.

Test-failure meanings: `401` / `INVALID_TOKEN` ⇒ token expired or revoked
(Reconnect); `400 invalid_grant` from the token endpoint ⇒ wrong Client
ID / Secret / refresh token; an empty `devices` list ⇒ nothing was ticked
when OpenAPI was activated, or the locks are bridge-paired.

## Command reference

```bash
node skills/xthings-home/xthings-home.js me
node skills/xthings-home/xthings-home.js devices [--locks] [--format table|csv]
node skills/xthings-home/xthings-home.js status [<deviceId> …] [--format table|csv]
node skills/xthings-home/xthings-home.js users <deviceId> [--format table|csv]
node skills/xthings-home/xthings-home.js user <deviceId> <userId>

node skills/xthings-home/xthings-home.js lock <deviceId> --allow-write --confirm
node skills/xthings-home/xthings-home.js unlock <deviceId> --allow-write --confirm
node skills/xthings-home/xthings-home.js mode <deviceId> normal|passage|locked --allow-write --confirm
node skills/xthings-home/xthings-home.js add-user <deviceId> --name "…" --pin <4-8 digits> [--type normal|temporary|admin] \
     [--from YYYY-MM-DD[ HH:mm]] [--to YYYY-MM-DD[ HH:mm]] [--days mon,tue,…] [--time HH:mm-HH:mm] [--limit N] --allow-write
node skills/xthings-home/xthings-home.js update-user <deviceId> <userId> [same flags] --allow-write
node skills/xthings-home/xthings-home.js delete-user <deviceId> <userId> --allow-write --confirm
node skills/xthings-home/xthings-home.js webhook set --url https://… --token <bearer> --allow-write
node skills/xthings-home/xthings-home.js command <deviceId> --capability st.x --name y [--args '{json}'] --allow-write [--confirm]
node skills/xthings-home/xthings-home.js auth-helper …     # local only (Method 2)
```

Flags: `--json` (raw envelope), `--compact`, `--format table|csv`,
`--no-wait` (skip the deferred-response re-read). Exit codes: `0` ok · `1`
API / device error · `2` usage · `3` network · `4` auth (Reconnect) · `5`
refused write · `6` rate limited.

Facts the commands are built on: the PIN is sent as a **string** (leading
zeros survive); `--days` map to `weeks` with `0 = Sunday … 6 = Saturday`;
`--from/--to` become `daterange ["YYYY-MM-DD HH:mm", …]` (defaults `00:00` /
`23:59`); `--time` becomes `timerange ["HH:mm","HH:mm"]`; schedules only
apply to `--type temporary` (the default when a schedule is given); user
type `1` is the account owner and is read-only; battery is a `1–5` level;
the door-sensor attribute is `sensorState` in the doc and `doorState` in the
field — both are read.

## What the API cannot do

- **No event / activity log** — "who unlocked the door at 3 am" is only in
  the Xthings Home app. Not exposed by the OpenAPI; nothing to build on.
- **Bridge UB01 / Air Portal locks** are invisible (see the top of this
  file).
- **No LAN / Bluetooth path** — cloud only. If U-tec's cloud is down, so is
  this.
- No homes / rooms, no lock settings (auto-lock, volume), no fingerprint /
  NFC / fob credentials, no firmware, no cameras.
- Webhooks (`Uhome.Configure Set`) only carry state changes and are reported
  unreliable; MarvinOS has no receiver for external apps yet — polling
  `status` is the source of truth.

## What syncs to the warehouse

**Nothing yet.** The API is POST-only (one `/action` endpoint with a JSON
envelope) and the declared warehouse engine is GET-only with a closed
vocabulary, so `app-manifest.json` declares `dataSources: []` and there is
no `sources/` directory. Follow-up: a scheduled MarvinOS workflow polling
`xthings-home status` into a `lock_status` table, and the `webhook set`
path once a receiver exists — see [FOLLOW-UPS.md](FOLLOW-UPS.md).

## FOLLOW-UPS

See [FOLLOW-UPS.md](FOLLOW-UPS.md). The first item — **register the
`xthingshome` OAuth provider in the core broker** — is what makes Method 1
work; everything else is secondary.

## GitHub-registered app

Like [`app-wordpress`](https://github.com/marvin-os/app-wordpress),
[`app-manyco`](https://github.com/marvin-os/app-manyco) and
[`app-unifi-access`](https://github.com/marvin-os/app-unifi-access), this
repository lives **outside** the core monorepo and is registered with
MarvinOS from GitHub. It contains no registry envelope — just the normal
in-tree layout.

### Branches

| Branch        | MarvinOS environment |
|---------------|----------------------|
| `development` | development          |
| `staging`     | staging              |
| `production`  | production           |

The three branches are kept **identical** (same commit) until the registry
supports per-environment refs. Promote by fast-forwarding:
`git checkout staging && git merge --ff-only development`.

## Local development loop

Symlink this checkout into a core `marvin` checkout so the existing linters,
aggregate builders and seeders see it as a normal app:

```bash
cd /path/to/marvin
ln -s ../../app-xthings-home apps/xthingshome   # adjust the relative path to where this repo lives
node scripts/connections/check-recipes.js       # recipe coverage
node scripts/build-apps-aggregate.js            # or whatever the current aggregate step is
```

Standalone checks (no core checkout needed):

```bash
npm run validate     # node scripts/validate.js — manifests, recipe, skill manifest, cross-file consistency
npm test             # node --test — envelope building, user-object building, write gating, deferred-response
                     #   handling, error-body handling (stubbed fetch), recipe/manifest consistency
node skills/xthings-home/xthings-home.js --help
node skills/xthings-home/xthings-home.js me     # needs the sandbox proxy for auth
```

## License

MIT — see [LICENSE](LICENSE).
