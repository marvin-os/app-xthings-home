#!/usr/bin/env node
"use strict";

/**
 * xthings-home.js — minimal U-tec "U Home OpenAPI" CLI for Xthings Home /
 * ULTRALOQ smart locks (https://doc.api.u-tec.com/).
 *
 * Zero npm dependencies; uses Node's global `fetch` (Node 18+). Inside the
 * MarvinOS sandbox `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY` route every request
 * through the mbx-proxy sidecar, which swaps the
 * `Authorization: Bearer proxy-internal` sentinel for the real
 * `Bearer <access token>` (OAuth2 token from the user's own OpenAPI client,
 * or one minted from the vaulted refresh token). This script never sees or
 * stores a credential — the ONLY exception is the local-only `auth-helper`
 * command, which refuses to run inside the sandbox.
 *
 * API facts this script leans on (U Home OpenAPI, doc.api.u-tec.com):
 *   - ONE endpoint: POST https://api.u-tec.com/action with a JSON envelope
 *     {header: {namespace, name, messageId (uuid v4), payloadVersion: "1"},
 *      payload: {...}}; the response mirrors the header and carries payload;
 *   - errors are USUALLY HTTP 200: payload.error {code, message}
 *     (INVALID_TOKEN = auth) or a top-level {code, message}; per-device
 *     errors live under payload.devices[].error (DEVICE_OFFLINE, ...);
 *   - Uhome.User Get → payload.user; Uhome.Device Discovery → payload.devices[]
 *     {id (MAC), name, category, handleType, deviceInfo, capabilities?};
 *     Uhome.Device Query {devices:[{id}]} → payload.devices[].states[]
 *     {capability, name, value}; Uhome.Device Command {devices:[{id, command:
 *     {capability, name, arguments?}}]};
 *   - writes answer st.deferredResponse {seconds}: the device acts
 *     asynchronously — wait, then re-Query;
 *   - st.lockUser add/update take a `user` object: {id?, name, type (0 normal
 *     | 2 temporary | 3 admin; 1 = owner, read-only), password (4-8 digit
 *     PIN — sent as a STRING to keep leading zeros), daterange ["YYYY-MM-DD
 *     HH:mm", "YYYY-MM-DD HH:mm"], weeks [0 Sunday .. 6 Saturday], timerange
 *     ["HH:mm", "HH:mm"], limit (uses; 0 = unlimited)}.
 *
 * Usage: node xthings-home.js <command> [args] [--flags]   (see --help)
 */

const crypto = require("crypto");

const pkg = { name: "MarvinOS-XthingsHome", version: "0.1.0" };

const AUTH_SENTINEL = "Bearer proxy-internal";
const API_BASE = "https://api.u-tec.com";
const ACTION_PATH = "/action";
const OAUTH_AUTHORIZE_URL = "https://oauth.u-tec.com/authorize";
const OAUTH_TOKEN_URL = "https://oauth.u-tec.com/token";
const OAUTH_SCOPE = "openapi";
const PAYLOAD_VERSION = "1";
const MIN_INTERVAL_MS = 1000; // no published rate limit — self-impose <= 1 request/s
const MAX_DEFERRED_WAIT_S = 10; // cap on the st.deferredResponse wait before re-Query
const LOCK_HANDLE_TYPES = ["utec-lock", "utec-lock-sensor"];
const LOCK_MODES = { normal: 0, passage: 1, locked: 2 };
const LOCK_MODE_LABELS = { 0: "normal", 1: "passage", 2: "locked" };
const USER_TYPES = { normal: 0, temporary: 2, admin: 3 };
const USER_TYPE_LABELS = { 0: "normal", 1: "owner", 2: "temporary", 3: "admin" };
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_LABELS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const CONFIRM_COMMANDS = ["lock", "unlock", "mode", "delete-user"];

const HELP = `xthings-home — U-tec U Home OpenAPI CLI for Xthings Home / ULTRALOQ locks (auth injected by mbx-proxy)

Usage: node xthings-home.js <command> [args] [--flags]

Reads
  me                                         The connected Xthings Home account (Uhome.User Get) — proves the connection
  devices [--locks] [--format table|csv]     Devices the OpenAPI client was granted (Uhome.Device Discovery): id, name,
                                             model, handleType; --locks keeps only locks. Locks paired through the
                                             Ultraloq Bridge UB01 / Air Portal are NOT listed.
  status [<deviceId> ...] [--format table|csv]
                                             Real-time state (Uhome.Device Query) of every lock, or of the given ids:
                                             lockState, lockMode, doorState, battery (1-5), online
  users <deviceId> [--format table|csv]      PIN-code users on a lock (st.lockUser list): id, name, type, schedule, limit
  user <deviceId> <userId>                   One PIN-code user (st.lockUser get)

Writes — only on an explicit user request, always with --allow-write
  lock <deviceId> --allow-write --confirm                  Lock the door (physical-world action)
  unlock <deviceId> --allow-write --confirm                Unlock the door (physical-world action)
  mode <deviceId> normal|passage|locked --allow-write --confirm
                                                           Working mode (passage = stays unlocked for anyone)
  add-user <deviceId> --name "..." --pin <4-8 digits> [--type normal|temporary|admin]
           [--from YYYY-MM-DD[ HH:mm]] [--to YYYY-MM-DD[ HH:mm]] [--days mon,tue,...] [--time HH:mm-HH:mm] [--limit N]
           --allow-write                                    Add a PIN-code user (schedules need --type temporary)
  update-user <deviceId> <userId> [same flags as add-user] --allow-write
                                                           Change a PIN-code user (only the flags given are sent)
  delete-user <deviceId> <userId> --allow-write --confirm   Remove a PIN-code user (the PIN stops working)
  webhook set --url https://... --token <bearer> --allow-write
                                                           Register the notification URL U-tec pushes state changes to
  command <deviceId> --capability st.x --name y [--args '{json}'] --allow-write [--confirm]
                                                           Generic capability command (st.switch on|off, st.switchLevel
                                                           setLevel {level} ...); --confirm needed for st.lock / delete

Local only (NEVER in the MarvinOS sandbox)
  auth-helper --client-id <id> --client-secret <secret> [--redirect-uri http://localhost:8765/callback]
                                                           One-time OAuth2 code flow on your own machine: prints the
                                                           authorize URL, catches the callback on localhost, exchanges
                                                           the code and prints the refresh token for the Connect form

Conventions
  --json       print the raw API envelope instead of the summarised shape
  --compact    print compact JSON (default is pretty-printed)
  --format     json (default) | table | csv — for list commands
  --no-wait    do not wait for st.deferredResponse and re-Query after a write
  --allow-write  required for every write; only pass it when the user explicitly asked for that change
  --confirm    additionally required for lock, unlock, mode and delete-user (physical-world access changes)

Exit codes
  0 ok · 1 API error (payload.error / per-device error / HTTP 4xx-5xx) · 2 usage error · 3 network error ·
  4 auth (401/403/407 or INVALID_TOKEN: Reconnect on the Xthings Home App page) ·
  5 refused write (missing --allow-write / --confirm) · 6 rate limited (429)

Examples
  node xthings-home.js me
  node xthings-home.js devices --format table
  node xthings-home.js status --format table
  node xthings-home.js users 64:E8:33:8E:20:D1 --format table
  node xthings-home.js unlock 64:E8:33:8E:20:D1 --allow-write --confirm
  node xthings-home.js add-user 64:E8:33:8E:20:D1 --name "Cleaner" --pin 048213 --type temporary \\
       --from 2026-01-05 --to 2026-03-31 --days mon,wed,fri --time 08:00-12:00 --allow-write
  node xthings-home.js delete-user 64:E8:33:8E:20:D1 8031091 --allow-write --confirm
`;

// ---------------------------------------------------------------------------
// arg parsing
// ---------------------------------------------------------------------------

const BOOLEAN_FLAGS = new Set(["allow-write", "confirm", "json", "compact", "locks", "no-wait", "help", "h"]);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    const m = /^--([a-zA-Z][a-zA-Z0-9-]*)(?:=(.*))?$/.exec(a);
    if (!m) {
      positional.push(a);
      continue;
    }
    const key = m[1];
    if (m[2] !== undefined) {
      flags[key] = m[2];
    } else if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
    } else if (i + 1 < argv.length && !/^--[a-zA-Z]/.test(argv[i + 1])) {
      flags[key] = argv[++i];
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function fail(msg, code = 2) {
  process.stderr.write(`xthings-home: ${msg}\n`);
  process.exit(code);
}

function note(msg) {
  process.stderr.write(`xthings-home: ${msg}\n`);
}

function str(v) {
  return v === undefined || v === true ? undefined : String(v);
}

function requireId(v, label = "id") {
  if (v === undefined || String(v).trim() === "" || /[\s/?#]/.test(String(v))) fail(`missing or invalid <${label}>`);
  return String(v).trim();
}

// ---------------------------------------------------------------------------
// pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** The U Home request envelope. messageId is a fresh uuid v4 unless injected. */
function buildEnvelope(namespace, name, payload = {}, { messageId } = {}) {
  return {
    header: { namespace, name, messageId: messageId || crypto.randomUUID(), payloadVersion: PAYLOAD_VERSION },
    payload,
  };
}

/** Payload for Uhome.Device Command on one device. */
function buildCommand(deviceId, capability, name, args) {
  const command = { capability, name };
  if (args !== undefined) command.arguments = args;
  return { devices: [{ id: deviceId, command }] };
}

/**
 * Classify a U Home response body. Errors are usually HTTP 200:
 *   - payload.error {code, message}  (INVALID_TOKEN → auth)
 *   - top-level {code, message} with a non-success code (no header)
 *   - per-device payload.devices[].error {code, message} (DEVICE_OFFLINE …)
 * Returns {ok, code, message, auth, deviceErrors[]}.
 */
function classifyResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "NOT_AN_ENVELOPE", message: "response is not a {header, payload} envelope", auth: false, deviceErrors: [] };
  }
  const authRe = /INVALID_TOKEN|TOKEN|UNAUTHORI[SZ]ED|AUTH|FORBIDDEN|PERMISSION/i;
  const payload = body.payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload) && payload.error && typeof payload.error === "object") {
    const code = String(payload.error.code || "ERROR");
    return { ok: false, code, message: payload.error.message, auth: authRe.test(code), deviceErrors: [] };
  }
  if (!body.header && body.code !== undefined) {
    const code = String(body.code);
    if (!["0", "200", "SUCCESS", "OK"].includes(code.toUpperCase())) {
      return { ok: false, code, message: body.message || body.msg, auth: authRe.test(code) || authRe.test(String(body.message || "")), deviceErrors: [] };
    }
  }
  if (!body.header && payload === undefined && body.data === undefined) {
    return { ok: false, code: "NOT_AN_ENVELOPE", message: "response is not a {header, payload} envelope", auth: false, deviceErrors: [] };
  }
  const deviceErrors = [];
  const devices = payload && Array.isArray(payload.devices) ? payload.devices : [];
  for (const d of devices) {
    if (d && d.error && typeof d.error === "object") deviceErrors.push({ id: d.id, code: String(d.error.code || "ERROR"), message: d.error.message });
  }
  const anyAuth = deviceErrors.some((e) => authRe.test(e.code));
  return { ok: true, code: "SUCCESS", message: undefined, auth: anyAuth, deviceErrors };
}

/** Is this discovered device a lock? (handleType, else capabilities, else category) */
function isLock(device) {
  if (!device || typeof device !== "object") return false;
  if (LOCK_HANDLE_TYPES.includes(String(device.handleType || ""))) return true;
  if (Array.isArray(device.capabilities) && device.capabilities.some((c) => String(c && c.capability ? c.capability : c) === "st.lock")) return true;
  return /lock/i.test(String(device.category || ""));
}

/** Discovery device → tidy row. */
function summariseDevice(d) {
  const info = d.deviceInfo || {};
  return {
    id: d.id,
    name: d.name,
    category: d.category,
    handleType: d.handleType,
    manufacturer: info.manufacturer,
    model: info.model,
    hwVersion: info.hwVersion,
    isLock: isLock(d),
    capabilities: Array.isArray(d.capabilities) ? d.capabilities.map((c) => (c && c.capability ? c.capability : c)) : undefined,
  };
}

/**
 * Flatten Query states[] into one object: lockState, lockMode (label),
 * doorState (sensorState in the doc, doorState in the field), battery (1-5),
 * online, plus every other capability as `<capability>.<name>`.
 */
function statesToObject(states) {
  const out = { lockState: undefined, lockMode: undefined, doorState: undefined, battery: undefined, online: undefined, deferredSeconds: undefined };
  for (const s of Array.isArray(states) ? states : []) {
    if (!s || typeof s !== "object") continue;
    const cap = String(s.capability || "");
    const name = String(s.name || "");
    const v = s.value;
    if (cap === "st.lock" && name === "lockState") out.lockState = v;
    else if (cap === "st.lock" && name === "lockMode") out.lockMode = LOCK_MODE_LABELS[v] !== undefined ? LOCK_MODE_LABELS[v] : v;
    else if (cap === "st.doorSensor" && (name === "sensorState" || name === "doorState")) out.doorState = v;
    else if (cap === "st.batteryLevel" && name === "level") out.battery = v;
    else if (cap === "st.healthCheck" && name === "status") out.online = v === undefined ? undefined : /^online$/i.test(String(v));
    else if (/^st\.deferredResponse$/i.test(cap) && name === "seconds") out.deferredSeconds = Number(v);
    else out[`${cap}.${name}`] = v;
  }
  return out;
}

/** The st.deferredResponse seconds (if any) in a Command response for one device, capped. */
function deferredSeconds(responsePayload, deviceId) {
  const devices = responsePayload && Array.isArray(responsePayload.devices) ? responsePayload.devices : [];
  for (const d of devices) {
    if (deviceId !== undefined && d && d.id !== deviceId) continue;
    const s = statesToObject(d && d.states).deferredSeconds;
    if (Number.isFinite(s) && s > 0) return Math.min(s, MAX_DEFERRED_WAIT_S);
  }
  return 0;
}

function parseDays(value) {
  const parts = String(value).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) throw new Error("--days needs at least one day (mon,tue,wed,thu,fri,sat,sun)");
  const weeks = [];
  for (const p of parts) {
    let n;
    if (/^\d$/.test(p)) n = Number(p);
    else if (DAYS[p.slice(0, 3)] !== undefined) n = DAYS[p.slice(0, 3)];
    if (n === undefined || n < 0 || n > 6) throw new Error(`--days: "${p}" is not a day (use mon,tue,wed,thu,fri,sat,sun or 0-6 with 0 = Sunday)`);
    if (!weeks.includes(n)) weeks.push(n);
  }
  return weeks.sort((a, b) => a - b);
}

function parseClock(value, label) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`${label} must be HH:mm (got "${value}")`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

function parseDateTime(value, label, defaultClock) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}:\d{2}))?$/.exec(String(value).trim());
  if (!m) throw new Error(`${label} must be YYYY-MM-DD or "YYYY-MM-DD HH:mm" (got "${value}")`);
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()) || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) throw new Error(`${label}: "${value}" is not a calendar date`);
  return `${date} ${m[4] ? parseClock(m[4], label) : defaultClock}`;
}

/**
 * The st.lockUser `user` object from CLI flags. The PIN is always a string
 * (leading zeros matter). Only the flags given are included; on add, name +
 * pin are required and type defaults to normal (temporary when a schedule is
 * given). Throws on bad input.
 */
function buildLockUser(flags, { update = false, userId } = {}) {
  const user = {};
  if (update) {
    if (userId === undefined || !/^\d+$/.test(String(userId))) throw new Error("update-user needs a numeric <userId> (from `users <deviceId>`)");
    user.id = Number(userId);
  }
  if (flags.name !== undefined) {
    const name = String(flags.name).trim();
    if (!name) throw new Error("--name must not be empty");
    user.name = name;
  }
  if (flags.pin !== undefined) {
    const pin = String(flags.pin).trim();
    if (!/^\d{4,8}$/.test(pin)) throw new Error("--pin must be 4-8 digits");
    user.password = pin; // string — keeps leading zeros
  }
  let type;
  if (flags.type !== undefined) {
    const t = String(flags.type).toLowerCase();
    if (USER_TYPES[t] === undefined) throw new Error(`--type must be one of ${Object.keys(USER_TYPES).join(", ")}`);
    type = USER_TYPES[t];
  }
  const hasSchedule = flags.from !== undefined || flags.to !== undefined || flags.days !== undefined || flags.time !== undefined || flags.limit !== undefined;
  if (flags.from !== undefined || flags.to !== undefined) {
    if (flags.from === undefined || flags.to === undefined) throw new Error("--from and --to must be given together");
    const start = parseDateTime(flags.from, "--from", "00:00");
    const end = parseDateTime(flags.to, "--to", "23:59");
    if (end <= start) throw new Error("--to must be after --from");
    user.daterange = [start, end];
  }
  if (flags.days !== undefined) user.weeks = parseDays(flags.days);
  if (flags.time !== undefined) {
    const m = /^([^-]+)-([^-]+)$/.exec(String(flags.time).trim());
    if (!m) throw new Error("--time must be HH:mm-HH:mm");
    const a = parseClock(m[1], "--time start");
    const b = parseClock(m[2], "--time end");
    if (b <= a) throw new Error("--time end must be after its start");
    user.timerange = [a, b];
  }
  if (flags.limit !== undefined) {
    const n = Number(flags.limit);
    if (!Number.isInteger(n) || n < 0) throw new Error("--limit must be a non-negative integer (0 = unlimited)");
    user.limit = n;
  }
  if (!update) {
    if (!user.name || !user.password) throw new Error("--name and --pin are required to add a user");
    if (type === undefined) type = hasSchedule ? USER_TYPES.temporary : USER_TYPES.normal;
  }
  if (type !== undefined) user.type = type;
  if (hasSchedule && type !== undefined && type !== USER_TYPES.temporary) throw new Error("date / day / time / limit schedules only apply to --type temporary");
  if (update && Object.keys(user).length === 1) throw new Error("nothing to send — pass at least one of --name, --pin, --type, --from/--to, --days, --time, --limit");
  return user;
}

/** Lock-user record → tidy row (id, name, type label, schedule summary, limit, status). */
function summariseLockUser(u) {
  const schedule = [];
  if (Array.isArray(u.daterange) && u.daterange.length) schedule.push(`${u.daterange[0]} → ${u.daterange[1]}`);
  else if (u.daterange && typeof u.daterange === "object") schedule.push(`${u.daterange.start} → ${u.daterange.end}`);
  if (Array.isArray(u.weeks) && u.weeks.length) schedule.push(u.weeks.map((d) => DAY_LABELS[d] || d).join(","));
  if (Array.isArray(u.timerange) && u.timerange.length) schedule.push(`${u.timerange[0]}-${u.timerange[1]}`);
  else if (u.timerange && typeof u.timerange === "object") schedule.push(`${u.timerange.start}-${u.timerange.end}`);
  return {
    id: u.id,
    name: u.name,
    type: USER_TYPE_LABELS[u.type] !== undefined ? USER_TYPE_LABELS[u.type] : u.type,
    schedule: schedule.length ? schedule.join(" ") : undefined,
    limit: u.limit === undefined || u.limit === 0 ? undefined : u.limit,
    status: u.status,
    syncStatus: u.sync_status,
  };
}

/** Write gate: every write needs --allow-write; physical-world access changes also --confirm. */
function checkWriteGate(flags, command) {
  if (!flags["allow-write"]) return `refusing to ${command} without --allow-write (pass it only when the user explicitly asked for this change)`;
  if (CONFIRM_COMMANDS.includes(command) && !flags.confirm) return `refusing to ${command} without --confirm — this changes who can physically get through a door; confirm with the user, then re-run with --allow-write --confirm`;
  return null;
}

/** True when running inside the MarvinOS sandbox / behind mbx-proxy (auth-helper must refuse). */
function inSandbox(env = process.env) {
  if (env.MARVINOS_PROXY || env.MARVINOS_SANDBOX || env.OPENCLAW_SANDBOX || env.USE_TRANSPARENT_PROXY) return true;
  if (env.NODE_USE_ENV_PROXY && (env.HTTPS_PROXY || env.https_proxy)) return true;
  return false;
}

/** Form-encoded token request body for the code / refresh grants (auth-helper only). */
function tokenRequestBody(params) {
  return new URLSearchParams(params).toString();
}

/** Read the wrapped token response {code, message, data:{access_token, refresh_token, …}} (tolerates an unwrapped one). */
function unwrapTokenResponse(body) {
  if (!body || typeof body !== "object") throw new Error("token endpoint did not answer JSON");
  const data = body.data && typeof body.data === "object" ? body.data : body;
  if (!data.access_token) throw new Error(`token endpoint answered without access_token (code ${body.code}: ${body.message || body.error_description || body.error || "no message"})`);
  return data;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function baseHeaders() {
  return {
    Authorization: AUTH_SENTINEL,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": `${pkg.name}/${pkg.version}`,
  };
}

// Injectable for tests (stubbed fetch / no-op sleep).
let fetchImpl = (...args) => globalThis.fetch(...args);
let sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms));
function setFetch(fn) {
  fetchImpl = fn;
}
function setSleep(fn) {
  sleepImpl = fn;
}
let lastCallAt = 0;

function authRemedy(status, code) {
  if (status === 407) {
    note("407 — no Xthings Home connection for this user/org (or the proxy could not inject the token). Ask the user to connect on the Xthings Home App page in MarvinOS (activate OpenAPI in the Xthings Home app → My Account → OpenAPI, upload Client ID + Secret, Connect). Never ask for a secret or token in chat.");
    return;
  }
  note(`${status}${code ? ` ${code}` : ""} — the access token was rejected, expired or revoked (or the refresh token no longer works). Ask the user to Reconnect on the Xthings Home App page in MarvinOS.`);
}

/** POST one envelope to /action; returns {payload, raw, deviceErrors}. Exits on errors. */
async function action(namespace, name, payload = {}, { messageId } = {}) {
  const url = `${API_BASE}${ACTION_PATH}`;
  const envelope = buildEnvelope(namespace, name, payload, { messageId });
  const init = { method: "POST", headers: baseHeaders(), body: JSON.stringify(envelope) };
  const wait = MIN_INTERVAL_MS - (Date.now() - lastCallAt);
  if (lastCallAt && wait > 0) await sleepImpl(wait);
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch (e) {
    const cause = e && e.cause && e.cause.code ? ` (${e.cause.code})` : "";
    note(`network error calling ${url}: ${e.message}${cause}`);
    process.exit(3);
  }
  lastCallAt = Date.now();
  const textBody = await res.text();
  let data;
  try {
    data = textBody ? JSON.parse(textBody) : {};
  } catch {
    data = { raw: textBody.slice(0, 2000) };
  }
  const hint = res.headers && typeof res.headers.get === "function" ? res.headers.get("x-marvinos-proxy-hint") : null;
  const label = `${namespace}/${name}`;
  if (!res.ok) {
    const code = data && (data.code || (data.payload && data.payload.error && data.payload.error.code));
    const err = { status: res.status, url, request: label, ...(code ? { code } : {}), ...(hint ? { proxyHint: hint } : {}), body: data };
    process.stderr.write(JSON.stringify(err, null, 2) + "\n");
    if (res.status === 407 || res.status === 401 || res.status === 403) {
      authRemedy(res.status, code);
      process.exit(4);
    }
    if (res.status === 429) {
      note("429 — U-tec is throttling. Wait (5s, 15s, 60s backoff) before retrying; do not loop. Poll status no faster than every 10 s.");
      process.exit(6);
    }
    process.exit(1);
  }
  // HTTP 200 does not mean success: check payload.error / top-level code.
  const cls = classifyResponse(data);
  if (!cls.ok) {
    const err = { status: res.status, url, request: label, code: cls.code, message: cls.message, ...(hint ? { proxyHint: hint } : {}), body: data };
    process.stderr.write(JSON.stringify(err, null, 2) + "\n");
    if (cls.auth) {
      authRemedy(res.status, cls.code);
      process.exit(4);
    }
    if (cls.code === "NOT_AN_ENVELOPE") note("The response is not a U Home envelope — is the request reaching https://api.u-tec.com/action?");
    process.exit(1);
  }
  return { payload: data.payload, raw: data, deviceErrors: cls.deviceErrors, auth: cls.auth };
}

/** Exit 1 (or 4) when the response carries per-device errors (DEVICE_OFFLINE …). */
function failOnDeviceErrors(res, { allowPartial = false } = {}) {
  if (!res.deviceErrors.length) return;
  process.stderr.write(JSON.stringify({ deviceErrors: res.deviceErrors }, null, 2) + "\n");
  if (res.auth) {
    authRemedy(200, res.deviceErrors[0].code);
    process.exit(4);
  }
  if (res.deviceErrors.some((e) => /OFFLINE/i.test(e.code))) {
    note("The lock is offline: the command was NOT accepted and U-tec does not replay it when the lock reconnects — re-run once `status` shows it online.");
  }
  if (!allowPartial) process.exit(1);
}

async function discovery() {
  const res = await action("Uhome.Device", "Discovery", {});
  const devices = res.payload && Array.isArray(res.payload.devices) ? res.payload.devices : [];
  return { devices, raw: res.raw };
}

async function query(ids) {
  const res = await action("Uhome.Device", "Query", { devices: ids.map((id) => ({ id })) });
  failOnDeviceErrors(res, { allowPartial: true });
  const devices = res.payload && Array.isArray(res.payload.devices) ? res.payload.devices : [];
  return { devices, raw: res.raw, deviceErrors: res.deviceErrors };
}

async function lockUserList(deviceId) {
  const res = await action("Uhome.Device", "Command", buildCommand(deviceId, "st.lockUser", "list"));
  failOnDeviceErrors(res);
  const d = (res.payload && Array.isArray(res.payload.devices) ? res.payload.devices : []).find((x) => x && x.id === deviceId) || (res.payload && res.payload.devices && res.payload.devices[0]) || {};
  return { users: Array.isArray(d.users) ? d.users : [], raw: res.raw };
}

// ---------------------------------------------------------------------------
// output
// ---------------------------------------------------------------------------

function print(data, flags) {
  process.stdout.write(flags.compact ? JSON.stringify(data) + "\n" : JSON.stringify(data, null, 2) + "\n");
}

function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function printTable(headers, rows, footer) {
  if (!headers.length) return process.stdout.write("(no columns)\n");
  const widths = headers.map((h, i) => Math.max(String(h).length, ...rows.map((r) => cellText(r[i]).length)));
  const line = (cells) => cells.map((c, i) => cellText(c).padEnd(widths[i])).join("  ") + "\n";
  process.stdout.write(line(headers));
  process.stdout.write(widths.map((w) => "-".repeat(w)).join("  ") + "\n");
  for (const r of rows) process.stdout.write(line(r));
  if (footer) process.stdout.write(`\n${footer}\n`);
}

function csvEscape(v) {
  const s = cellText(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function printCsv(headers, rows) {
  process.stdout.write(headers.map(csvEscape).join(",") + "\n");
  for (const r of rows) process.stdout.write(r.map(csvEscape).join(",") + "\n");
}

function emitList(objects, flags, { columns, extra } = {}) {
  const format = str(flags.format) || "json";
  if (format === "json") return print({ ...(extra || {}), count: objects.length, items: objects }, flags);
  const headers = columns || Array.from(objects.reduce((set, o) => (Object.keys(o).forEach((k) => set.add(k)), set), new Set()));
  const rows = objects.map((o) => headers.map((h) => o[h]));
  if (format === "table") return printTable(headers, rows, `${rows.length} row(s)`);
  if (format === "csv") return printCsv(headers, rows);
  fail("--format must be json, table or csv");
}

function requireWrite(flags, command) {
  const refusal = checkWriteGate(flags, command);
  if (refusal) fail(refusal, 5);
}

function tryBuild(fn) {
  try {
    return fn();
  } catch (e) {
    return fail(e.message);
  }
}

// ---------------------------------------------------------------------------
// commands — reads
// ---------------------------------------------------------------------------

async function cmdMe(_pos, flags) {
  const res = await action("Uhome.User", "Get", {});
  if (flags.json) return print(res.raw, flags);
  const u = (res.payload && res.payload.user) || {};
  print({ id: u.id, firstName: u.first_name || u.FirstName, lastName: u.last_name || u.lastName, raw: Object.keys(u).length ? undefined : res.payload }, flags);
}

async function cmdDevices(_pos, flags) {
  const { devices, raw } = await discovery();
  if (flags.json) return print(raw, flags);
  const items = devices.map(summariseDevice).filter((d) => !flags.locks || d.isLock);
  if (!items.length) note("No devices. If a lock is missing it is paired through the Ultraloq Bridge UB01 / Air Portal (not exposed by the OpenAPI) or was not ticked when OpenAPI was activated in the Xthings Home app.");
  emitList(items, flags, { columns: ["id", "name", "model", "handleType", "category", "isLock"] });
}

async function cmdStatus(pos, flags) {
  const { devices } = await discovery();
  const names = new Map(devices.map((d) => [d.id, d]));
  let ids = pos.slice(1).map((id) => requireId(id, "deviceId"));
  if (!ids.length) ids = devices.filter(isLock).map((d) => d.id);
  if (!ids.length) {
    note("No locks in Discovery. Locks paired through the Ultraloq Bridge UB01 / Air Portal are not exposed by the OpenAPI; native Wi-Fi locks must be ticked when OpenAPI is activated in the Xthings Home app.");
    return emitList([], flags, { columns: ["id", "name", "lockState", "lockMode", "doorState", "battery", "online"] });
  }
  const { devices: states, raw, deviceErrors } = await query(ids);
  if (flags.json) return print(raw, flags);
  const items = states.filter((d) => d && !d.error).map((d) => {
    const meta = names.get(d.id) || {};
    const s = statesToObject(d.states);
    delete s.deferredSeconds;
    return { id: d.id, name: meta.name, model: meta.deviceInfo && meta.deviceInfo.model, ...s };
  });
  emitList(items, flags, { columns: ["id", "name", "lockState", "lockMode", "doorState", "battery", "online"], extra: deviceErrors.length ? { deviceErrors } : undefined });
}

async function cmdUsers(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const { users, raw } = await lockUserList(deviceId);
  if (flags.json) return print(raw, flags);
  emitList(users.map(summariseLockUser), flags, { columns: ["id", "name", "type", "schedule", "limit", "status", "syncStatus"], extra: { deviceId } });
}

async function cmdUser(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const userId = requireId(pos[2], "userId");
  if (!/^\d+$/.test(userId)) fail("<userId> must be numeric (from `users <deviceId>`)");
  const res = await action("Uhome.Device", "Command", buildCommand(deviceId, "st.lockUser", "get", { id: Number(userId) }));
  failOnDeviceErrors(res);
  if (flags.json) return print(res.raw, flags);
  const d = (res.payload && res.payload.devices && res.payload.devices[0]) || {};
  const u = d.user || (Array.isArray(d.users) ? d.users.find((x) => String(x.id) === userId) || d.users[0] : undefined);
  if (!u) fail(`user ${userId} not found on ${deviceId}`, 1);
  print({ deviceId, ...summariseLockUser(u), raw: u }, flags);
}

// ---------------------------------------------------------------------------
// commands — writes
// ---------------------------------------------------------------------------

/** Run a Command, then (unless --no-wait) honour st.deferredResponse and re-read the state. */
async function commandThenRecheck(deviceId, capability, name, args, flags, { recheck = "query" } = {}) {
  const payload = buildCommand(deviceId, capability, name, args);
  const res = await action("Uhome.Device", "Command", payload);
  failOnDeviceErrors(res);
  const sent = { deviceId, command: payload.devices[0].command };
  if (sent.command.arguments && sent.command.arguments.user && sent.command.arguments.user.password) {
    sent.command = { ...sent.command, arguments: { user: { ...sent.command.arguments.user, password: "****" } } };
  }
  const out = { sent, result: res.payload };
  const wait = deferredSeconds(res.payload, deviceId);
  if (wait && !flags["no-wait"]) {
    note(`device answered st.deferredResponse — waiting ${wait}s before re-reading`);
    await sleepImpl(wait * 1000);
    if (recheck === "query") {
      const { devices } = await query([deviceId]);
      const d = devices.find((x) => x && x.id === deviceId) || devices[0];
      const s = statesToObject(d && d.states);
      delete s.deferredSeconds;
      out.waitedSeconds = wait;
      out.state = s;
    } else if (recheck === "users") {
      const { users } = await lockUserList(deviceId);
      out.waitedSeconds = wait;
      out.users = users.map(summariseLockUser);
    }
  } else if (wait) {
    out.deferredSeconds = wait;
    out.note = `The lock acts asynchronously — run \`status ${deviceId}\` after ~${wait}s to see the result.`;
  }
  if (flags.json) return print(res.raw, flags);
  print(out, flags);
}

async function cmdLock(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  requireWrite(flags, "lock");
  await commandThenRecheck(deviceId, "st.lock", "lock", undefined, flags);
}

async function cmdUnlock(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  requireWrite(flags, "unlock");
  await commandThenRecheck(deviceId, "st.lock", "unlock", undefined, flags);
}

async function cmdMode(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const mode = str(pos[2]) && String(pos[2]).toLowerCase();
  if (!mode || LOCK_MODES[mode] === undefined) fail(`mode must be one of ${Object.keys(LOCK_MODES).join(", ")}`);
  requireWrite(flags, "mode");
  await commandThenRecheck(deviceId, "st.lock", "setMode", { mode: LOCK_MODES[mode] }, flags);
}

async function cmdAddUser(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  requireWrite(flags, "add-user");
  const user = tryBuild(() => buildLockUser(flags));
  await commandThenRecheck(deviceId, "st.lockUser", "add", { user }, flags, { recheck: "users" });
}

async function cmdUpdateUser(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const userId = requireId(pos[2], "userId");
  requireWrite(flags, "update-user");
  const user = tryBuild(() => buildLockUser(flags, { update: true, userId }));
  await commandThenRecheck(deviceId, "st.lockUser", "update", { user }, flags, { recheck: "users" });
}

async function cmdDeleteUser(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const userId = requireId(pos[2], "userId");
  if (!/^\d+$/.test(userId)) fail("<userId> must be numeric (from `users <deviceId>`)");
  requireWrite(flags, "delete-user");
  await commandThenRecheck(deviceId, "st.lockUser", "delete", { id: Number(userId) }, flags, { recheck: "users" });
}

async function cmdWebhook(pos, flags) {
  if (pos[1] !== "set") fail("usage: webhook set --url https://... --token <bearer> --allow-write");
  requireWrite(flags, "webhook set");
  const url = str(flags.url);
  const token = str(flags.token);
  if (!url || !/^https?:\/\/\S+$/.test(url)) fail("--url must be an http:// or https:// URL (https needs a CA-signed certificate)");
  if (!token || token.length < 8) fail("--token must be the bearer U-tec will present to your URL (8+ chars)");
  const res = await action("Uhome.Configure", "Set", { configure: { notification: { access_token: token, url } } });
  if (flags.json) return print(res.raw, flags);
  print({ sent: { url, access_token: "****" }, result: res.payload, note: "Webhooks carry state changes only and are reported unreliable — keep polling `status` (>= 10 s apart) as the backstop." }, flags);
}

async function cmdCommand(pos, flags) {
  const deviceId = requireId(pos[1], "deviceId");
  const capability = str(flags.capability);
  const name = str(flags.name);
  if (!capability || !/^st\.[A-Za-z]+$/.test(capability)) fail("--capability must look like st.switch / st.switchLevel / st.lock / st.lockUser");
  if (!name || !/^[A-Za-z]+$/.test(name)) fail("--name is the command name (on, off, setLevel, lock, unlock, setMode, list, …)");
  let args;
  if (flags.args !== undefined) {
    try {
      args = JSON.parse(String(flags.args));
    } catch (e) {
      fail(`--args must be JSON: ${e.message}`);
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) fail("--args must be a JSON object");
    if (args.user && args.user.password !== undefined) args.user.password = String(args.user.password);
  }
  const readOnly = capability === "st.lockUser" && ["list", "get"].includes(name);
  if (!readOnly) {
    requireWrite(flags, "command");
    if ((capability === "st.lock" || name === "delete") && !flags.confirm) fail(`refusing ${capability} ${name} without --confirm — this changes who can physically get through a door`, 5);
  }
  await commandThenRecheck(deviceId, capability, name, args, flags, { recheck: capability === "st.lockUser" ? "users" : "query" });
}

// ---------------------------------------------------------------------------
// auth-helper — LOCAL ONLY (one-time OAuth2 authorization-code flow)
// ---------------------------------------------------------------------------

async function cmdAuthHelper(_pos, flags) {
  if (inSandbox()) {
    fail("auth-helper must run on your own machine, never inside the MarvinOS sandbox (a proxy / sandbox environment was detected). Run it locally and paste the refresh token into the Connect form.", 5);
  }
  const clientId = str(flags["client-id"]);
  const clientSecret = str(flags["client-secret"]);
  const redirectUri = str(flags["redirect-uri"]) || "http://localhost:8765/callback";
  if (!clientId || !clientSecret) fail("auth-helper needs --client-id and --client-secret (Xthings Home app → My Account → OpenAPI)");
  let redirect;
  try {
    redirect = new URL(redirectUri);
  } catch {
    fail(`--redirect-uri "${redirectUri}" is not a URL`);
  }
  if (!/^(localhost|127\.0\.0\.1)$/.test(redirect.hostname) || redirect.protocol !== "http:") fail("--redirect-uri must be http://localhost:<port>/<path> (the helper listens there); set the same value as the Redirect URI in the Xthings Home app");
  const port = Number(redirect.port || 80);
  const state = crypto.randomBytes(16).toString("hex");
  const authorizeUrl = `${OAUTH_AUTHORIZE_URL}?${new URLSearchParams({ response_type: "code", client_id: clientId, scope: OAUTH_SCOPE, redirect_uri: redirectUri, state }).toString()}`;

  const http = require("http");
  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, `http://${redirect.host}`);
      if (u.pathname !== redirect.pathname) {
        res.writeHead(404).end("not the callback path");
        return;
      }
      const got = u.searchParams.get("code") || u.searchParams.get("authorization_code");
      const gotState = u.searchParams.get("state");
      if (!got) {
        res.writeHead(400, { "Content-Type": "text/plain" }).end(`no code in the callback (${u.searchParams.get("error") || "unknown error"})`);
        return;
      }
      if (gotState !== state) {
        res.writeHead(400, { "Content-Type": "text/plain" }).end("state mismatch — start over");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" }).end("Authorized. You can close this tab and return to the terminal.");
      server.close();
      resolve(got);
    });
    server.on("error", reject);
    server.listen(port, redirect.hostname, () => {
      process.stderr.write(`\nListening on ${redirectUri}\n\n1. Make sure the Redirect URI in the Xthings Home app (My Account → OpenAPI) is exactly: ${redirectUri}\n2. Open this URL in your browser, sign in to U-tec and approve:\n\n${authorizeUrl}\n\n`);
    });
  });
  process.stderr.write("Code received — exchanging it for tokens…\n");
  const res = await fetchImpl(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": `${pkg.name}/${pkg.version}` },
    body: tokenRequestBody({ grant_type: "authorization_code", code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri }),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    fail(`token endpoint answered ${res.status} with a non-JSON body: ${text.slice(0, 300)}`, 1);
  }
  let tokens;
  try {
    tokens = unwrapTokenResponse(body);
  } catch (e) {
    fail(`${e.message} (HTTP ${res.status})`, 1);
  }
  if (!tokens.refresh_token) fail("the token response carries no refresh_token — cannot use the advanced method; use the Sign-in method instead", 1);
  process.stdout.write(`\nAccess token: (not shown — expires in ${tokens.expires_in || "?"} s; MarvinOS mints its own from the refresh token)\nScope: ${tokens.scope || OAUTH_SCOPE}\n\nRefresh token — paste this into the Connect form (Xthings Home App page → Connect → Advanced → Refresh token), together with the Client ID and Client Secret:\n\n${tokens.refresh_token}\n\nDo not share it anywhere else; it grants access to your locks until revoked in the Xthings Home app.\n`);
}

const COMMANDS = {
  me: cmdMe,
  devices: cmdDevices,
  status: cmdStatus,
  users: cmdUsers,
  user: cmdUser,
  lock: cmdLock,
  unlock: cmdUnlock,
  mode: cmdMode,
  "add-user": cmdAddUser,
  "update-user": cmdUpdateUser,
  "delete-user": cmdDeleteUser,
  webhook: cmdWebhook,
  command: cmdCommand,
  "auth-helper": cmdAuthHelper,
};

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0];
  if (!cmd || flags.help || flags.h || cmd === "help") {
    process.stdout.write(HELP);
    return;
  }
  const fn = COMMANDS[cmd];
  if (!fn) fail(`unknown command "${cmd}" (see --help)`);
  await fn(positional, flags);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    fail(e && e.stack ? e.stack : String(e), 1);
  });
}

module.exports = {
  parseArgs,
  buildEnvelope,
  buildCommand,
  classifyResponse,
  isLock,
  summariseDevice,
  statesToObject,
  deferredSeconds,
  parseDays,
  buildLockUser,
  summariseLockUser,
  checkWriteGate,
  inSandbox,
  tokenRequestBody,
  unwrapTokenResponse,
  setFetch,
  setSleep,
  action,
  main,
  CONFIRM_COMMANDS,
  LOCK_MODES,
  USER_TYPES,
  API_BASE,
  ACTION_PATH,
  AUTH_SENTINEL,
  OAUTH_AUTHORIZE_URL,
  OAUTH_TOKEN_URL,
  MAX_DEFERRED_WAIT_S,
};
