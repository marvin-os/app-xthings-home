---
name: xthings-home
description: "Xthings Home / U-tec ULTRALOQ smart locks via the U Home OpenAPI — list the locks on the account, read lock state (locked / unlocked / jammed), working mode, door open / closed, battery and online status, list the PIN-code users on a lock; and, only when explicitly asked and confirmed, lock or unlock a door, change its working mode (normal / passage / locked), add / update / delete PIN-code users with date, weekday, time-of-day and use-count schedules. Use when the user asks whether a door is locked, wants a door locked or unlocked, or wants someone given / removed a door code. Physical-world writes are confirm-first. Auth is injected by the proxy — no token handling needed."
user-invocable: true
metadata:
  {
    "openclaw":
      {
        "emoji": "🔐",
        "requires": { "bins": ["node"] },
        "install": [],
      },
  }
---

> **MarvinOS:** This skill runs inside the MarvinOS sandbox. Auth is injected
> on the wire by the `mbx-proxy` sidecar from the user's (or the org's)
> Xthings Home connection: the OAuth2 access token of the user's own U-tec
> OpenAPI client (`app:xthingshome:oauth:xthingshome:token`), or one minted
> from the vaulted refresh token (advanced method). `xthings-home.js` sends
> `Authorization: Bearer proxy-internal` — a non-secret sentinel — and the
> proxy swaps in the real token on outbound HTTPS to `api.u-tec.com`. The
> token never reaches the sandbox, by design.
>
> Consequences you MUST internalise:
>
> - NEVER ask the user to paste a client secret, refresh token or access
>   token into chat, and never put a token in a header, env var or file
>   yourself — just run the commands below. Never run `auth-helper` here.
> - If there is no connection the proxy fails the request with HTTP **407**
>   whose JSON body has `errorCode: "missing_secret"` and a `remedy` carrying
>   the Connect link — that is the only real evidence of a missing
>   connection. Connecting is self-serve and free: Xthings Home app (≥ 3.5.5)
>   → **My Account → OpenAPI → Activate** (choose role + devices), set the
>   **Redirect URI** to the callback URL shown on the Xthings Home App page in
>   MarvinOS, upload Client ID + Client Secret there, click **Connect**.
>   `xthings-home.js` prints the `X-MarvinOS-Proxy-Hint` header as
>   `proxyHint`.
> - **A missing lock is the usual surprise.** Locks paired through the
>   **Ultraloq Bridge UB01** (Wi-Fi bridge) or Air Portal are **not** exposed
>   by the OpenAPI — only locks with their own Wi-Fi (U-Bolt WiFi / Pro WiFi,
>   Bolt-F, Latch, U-Tec Lever WiFi …) appear in `devices`. If a lock the
>   user expects is missing, explain that (and that devices must be ticked
>   when OpenAPI is activated in the app); it is not a connection problem.
> - U-tec answers **HTTP 200 with an error** for most failures. The CLI
>   checks `payload.error` / top-level `code` and per-device
>   `payload.devices[].error`: `INVALID_TOKEN` (or a real 401/403) means the
>   token expired or was revoked → exit 4, Reconnect on the App page;
>   `DEVICE_OFFLINE` → exit 1 — the command was **not** accepted and is not
>   replayed when the lock reconnects.
> - To find out whether it works: **just run `me`** (then `devices`).

# xthings-home

Read and control U-tec ULTRALOQ locks (Xthings Home account) from the
sandbox. The CLI is dependency-free and runs with `node` from this skill's
directory (the `dir:` that `marvin-caps skills` prints for `xthings-home`):

```bash
node xthings-home.js <command> [args] [--flags]
node xthings-home.js --help
```

The whole API is **one endpoint** — `POST https://api.u-tec.com/action` with
a JSON envelope `{header: {namespace, name, messageId, payloadVersion: "1"},
payload}` — the CLI builds it (fresh uuid v4 per call).

## When to use

✅ "Is the front door locked?", "is the garage door open?", "how's the
battery on the back-door lock?", "which locks are offline?", "who has a code
on the office door?", "lock the front door" / "unlock the side door" / "put
the shop door in passage mode until 5" (physical writes — see Safety), "give
the cleaner a code that works Mon/Wed/Fri 8–12 until March", "remove Bob's
code".

❌ "Who unlocked the door at 3 am?" — the OpenAPI has **no event / activity
log**; that lives only in the Xthings Home app. Homes / rooms, lock settings
(auto-lock timing, volume), fingerprints / NFC / key fobs, firmware, LAN /
Bluetooth control (cloud-only API), locks behind a Bridge UB01, Air Portal
devices, U-tec cameras.

## Workflow

1. **Confirm the account.** `node xthings-home.js me` returns the connected
   account (`id`, `firstName`, `lastName`). This is also the recipe's test
   probe.
2. **Find the lock.** `devices --format table` lists every device the
   OpenAPI client was granted: `id` (the device MAC, e.g.
   `64:E8:33:8E:20:D1`), `name`, `model`, `handleType` (`utec-lock`,
   `utec-lock-sensor` = lock with door sensor; `utec-dimmer` / `utec-switch`
   / `utec-light-rgbaw-br` = non-lock devices), `isLock`. Use the `id` in
   every other command.
3. **State.** `status --format table` (all locks) or `status <id> …`:
   `lockState` (`Locked | Unlocked | Jammed | Unknown`), `lockMode`
   (`normal | passage | locked`), `doorState` (`Open | Closed`, only locks
   with a door sensor), `battery` (**1–5**, not a percentage — 1 = replace
   now), `online` (true/false). State is read from the cloud; poll **no more
   often than every 10 s** and never loop.
4. **Codes.** `users <id> --format table` lists the PIN-code users on the
   lock: numeric `id`, `name`, `type` (`owner` = the account, read-only;
   `normal`; `temporary` = scheduled; `admin`), `schedule` summary (date
   range, weekdays, daily time window), `limit` (remaining uses, if any),
   `status`, `syncStatus` (`0` = not yet written to the lock — it was
   offline). `user <id> <userId>` shows one.
5. **Times.** Schedules are the lock's local time as U-tec stores them
   (`YYYY-MM-DD HH:mm`, `HH:mm`); the API carries no time zone. Quote them
   as given.

## Commands

```bash
# Reads
node xthings-home.js me
node xthings-home.js devices [--locks] [--format table|csv]
node xthings-home.js status [--format table|csv]                 # every lock
node xthings-home.js status 64:E8:33:8E:20:D1 [<id> …]           # given locks
node xthings-home.js users 64:E8:33:8E:20:D1 --format table
node xthings-home.js user 64:E8:33:8E:20:D1 8031091

# Writes — only on an explicit user request, always with --allow-write
node xthings-home.js lock 64:E8:33:8E:20:D1 --allow-write --confirm
node xthings-home.js unlock 64:E8:33:8E:20:D1 --allow-write --confirm
node xthings-home.js mode 64:E8:33:8E:20:D1 normal|passage|locked --allow-write --confirm
node xthings-home.js add-user 64:E8:33:8E:20:D1 --name "Cleaner" --pin 048213 --allow-write
node xthings-home.js add-user 64:E8:33:8E:20:D1 --name "Cleaner" --pin 048213 --type temporary \
     --from 2026-01-05 --to 2026-03-31 --days mon,wed,fri --time 08:00-12:00 [--limit 20] --allow-write
node xthings-home.js update-user 64:E8:33:8E:20:D1 8031091 --pin 7731 [--name …] [--from … --to …] [--days …] [--time …] [--limit …] --allow-write
node xthings-home.js delete-user 64:E8:33:8E:20:D1 8031091 --allow-write --confirm
node xthings-home.js webhook set --url https://hooks.example.com/utec --token <bearer-u-tec-will-send> --allow-write
node xthings-home.js command 70:04:1D:35:66:2A --capability st.switch --name off --allow-write
node xthings-home.js command 70:04:1D:35:66:2A --capability st.switchLevel --name setLevel --args '{"level":50}' --allow-write
```

Flags: `--json` prints the raw API envelope instead of the summarised shape
(use it when a field you need is not in the summary); `--compact`
single-line JSON; `--format table|csv` for list commands; `--no-wait` skips
the deferred-response wait after a write.

Exit codes: `0` ok · `1` API error (`payload.error`, per-device error such
as `DEVICE_OFFLINE`, or HTTP 4xx/5xx) · `2` usage · `3` network · `4` auth
(401/403/407 or `INVALID_TOKEN` → Reconnect on the App page) · `5` refused
write · `6` rate limited.

## Safety — writes

1. **Never run a write without the user's explicit ask.** The CLI refuses
   every write (exit 5) unless `--allow-write` is given; only add it when the
   user asked for exactly that change, after telling them what you will send.
   The CLI prints the exact payload under `sent` (PINs masked) — echo it
   back.
2. **`lock`, `unlock`, `mode` and `delete-user` change who can physically
   get through a door.** They additionally require `--confirm`. Before
   passing it: name the lock (from `devices`), say what will happen ("unlock
   *Front Door* now", "*Shop Door* stays unlocked for anyone — passage
   mode", "Bob's code stops working") and get a clear yes from the user **in
   this conversation**. Never unlock on a vague request, never on behalf of
   someone who is not the user, never loop. Passage mode has no built-in
   end — remind the user to set it back to `normal`.
3. **Codes.** `add-user` needs `--name` and `--pin` (4–8 digits; leading
   zeros are kept — the PIN is sent as a string). Schedules (`--from/--to`
   date range, `--days`, `--time`, `--limit`) only apply to
   `--type temporary` (the default when a schedule is given). The PIN is
   given to the user once in `sent` only masked — tell the user the code you
   sent **once** and do not repeat it in summaries. `update-user` sends only
   the flags given plus the `id`. The `owner` (type 1) user cannot be
   changed.
4. **Writes are asynchronous.** The lock answers `st.deferredResponse
   {seconds}`; the CLI waits that long (capped at 10 s) and re-reads the
   state (`state` for lock / unlock / mode, `users` after a code change).
   If the re-read still shows the old state, say so and suggest `status` a
   little later — do not re-send the command.
5. **Offline locks.** A write to an offline lock fails with
   `DEVICE_OFFLINE` and is **not** replayed when the lock reconnects
   (`users` shows `syncStatus: 0` for codes not yet written). Tell the user;
   re-run only once `status` shows the lock online — never queue retries.
6. `command` is a raw capability passthrough for non-lock devices
   (`st.switch on|off`, `st.switchLevel setLevel`); using it for `st.lock`
   or a `delete` also needs `--confirm`.

## Notes

- Connections are **per user by default**: each person's OpenAPI client sees
  only the devices they ticked when activating it in the Xthings Home app.
  Run `devices` before concluding a lock "does not exist".
- The **Ultraloq Bridge UB01** / Air Portal limitation is community-confirmed
  (not official): bridged locks are simply absent from Discovery.
- `battery` is a **1–5 level**, not a percent. `doorState` is only reported
  by locks with a door sensor (`utec-lock-sensor`); the field is
  `sensorState` in the doc and `doorState` in the field — the CLI accepts
  both.
- No published rate limit: the CLI spaces its calls ≥ 1 s apart; poll
  `status` no more often than every 10 s.
- **Webhooks** (`webhook set`) register a URL U-tec pushes state changes to
  (`Uhome.Configure Set`); they carry state changes only and are reported
  unreliable — treat polling `status` as the source of truth. MarvinOS does
  not expose a receiver for external apps yet (see the README follow-ups).
- There is **no event log**, no homes / rooms, no LAN or Bluetooth path.
  "Who came in" questions cannot be answered from this API — say so.
- Nothing syncs to the warehouse yet (the API is POST-only; the declared
  engine is GET-only). Answer everything live.
- `auth-helper` exists for the advanced connect method and is **local
  only**: it refuses to run in the sandbox. If a user needs it, point them at
  the README — never run it or ask for its output in chat.
- Output is JSON by default so it can be piped into further processing.
