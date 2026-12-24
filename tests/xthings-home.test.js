"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const xh = require(path.join(ROOT, "skills", "xthings-home", "xthings-home.js"));

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const app = readJson("app-manifest.json");
const recipe = readJson("connections/xthingshome/marvinos-connection.json");
const skill = readJson("skills/xthings-home/marvinos-manifest.json");

const CLI = path.join(ROOT, "skills", "xthings-home", "xthings-home.js");
const cliEnv = () => ({ ...process.env, NODE_NO_WARNINGS: "1" });
const run = (args, env) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...cliEnv(), ...(env || {}) } });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DEV = "64:E8:33:8E:20:D1";

xh.setSleep(async () => {});

// ---------------------------------------------------------------------------
// manifests parse + cross-file consistency
// ---------------------------------------------------------------------------

test("identity: app slug == providerKey == oauth name == provider == ownerOrg slug == 'xthingshome' (no hyphen); skill is 'xthings-home'", () => {
  assert.equal(app.slug, "xthingshome");
  assert.match(app.slug, /^[a-z][a-z0-9]{0,62}$/);
  assert.equal(recipe.providerKey, "xthingshome");
  assert.equal(app.ownerOrg.slug, "xthingshome");
  assert.deepEqual(app.dataSources, []);
  assert.ok(!fs.existsSync(path.join(ROOT, "sources")), "no sources/ (POST-only API)");
  assert.deepEqual(app.skills.map((s) => s.name), ["xthings-home"]);
  assert.equal(skill.name, "xthings-home");
  assert.deepEqual(skill.requiredConnections.map((r) => r.providerKey), ["xthingshome", "xthingshome"]);
  assert.deepEqual(skill.setup.oauth.map((o) => [o.name, o.provider]), [["xthingshome", "xthingshome"]]);
  assert.deepEqual(app.authenticationMethods.map((m) => [m.type, m.provider || m.secretName]), [["OAuth", "xthingshome"], ["API_KEY", "xthingshome-refresh-token"]]);
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(fs.readFileSync(path.join(ROOT, "skills/xthings-home/SKILL.md"), "utf8"));
  assert.match(fm[1], /^name:\s*xthings-home$/m);
});

test("oauth: setup.oauth entry — scope openapi, no MarvinOS default client, user/org override, setup guide, provider endpoints; route uses app:xthingshome:oauth:xthingshome:token", () => {
  const o = skill.setup.oauth[0];
  assert.deepEqual(o.scopes, ["openapi"]);
  assert.deepEqual(o.clientResolution, { marvinosDefault: false, allowOrgOverride: true, allowUserOverride: true });
  assert.ok(o.credentialSetupGuide.steps.some((s) => /My Account/.test(s) && /OpenAPI/.test(s)));
  assert.ok(o.credentialSetupGuide.steps.some((s) => /Redirect URI/.test(s)));
  assert.equal(o.providerConfig.authorizeUrl, "https://oauth.u-tec.com/authorize");
  assert.equal(o.providerConfig.tokenUrl, "https://oauth.u-tec.com/token");
  assert.equal(o.providerConfig.tokenPath, "data.access_token");
  assert.equal(o.providerConfig.refreshTokenPath, "data.refresh_token");
  assert.equal(o.providerConfig.expiresInPath, "data.expires_in");
  assert.equal(o.openclawDummyValue, "proxy-internal");

  const route = skill.routes[0];
  assert.equal(route.baseUrl, "https://api.u-tec.com");
  assert.equal(route.auth.type, "oauth");
  assert.equal(route.auth.provider, "xthingshome");
  assert.equal(route.auth.headerName, "Authorization");
  assert.equal(route.auth.template, "Bearer {{secret}}");
  assert.equal(route.auth.secretName, "app:xthingshome:oauth:xthingshome:token");
  assert.deepEqual(route.auth.resolveOrder, ["user", "organization"]);
  assert.deepEqual(skill.requires.apis, ["api.u-tec.com"]);
  assert.ok(route.endpoints.every((e) => e.method === "POST" && e.path === "/action"));
  assert.ok(route.endpoints.every((e) => /^(WRITE|READ-ONLY POST:)/.test(e.description)));
  assert.ok(route.endpoints.some((e) => /Uhome\.User \/ Get/.test(e.description) && /^READ-ONLY POST:/.test(e.description)));
  assert.ok(route.endpoints.some((e) => /st\.lock lock\|unlock/.test(e.description) && /^WRITE/.test(e.description) && /--confirm/.test(e.description)));
  assert.ok(route.endpoints.some((e) => /Bridge UB01/.test(e.description)));
});

test("advanced route: loginExchange refresh_token grant at https://oauth.u-tec.com/token, form body, wrapped token at data.access_token, kebab secrets == connection fields", () => {
  const route = skill.routes[1];
  assert.equal(route.baseUrl, "https://api.u-tec.com");
  assert.equal(route.auth.type, "loginExchange");
  assert.equal(route.auth.template, undefined);
  const le = route.auth.loginExchange;
  assert.equal(le.grant, "custom");
  assert.equal(le.tokenUrl, "https://oauth.u-tec.com/token");
  assert.equal(le.bodyFormat, "form");
  assert.deepEqual(le.bodyTemplate, { grant_type: "refresh_token", refresh_token: "{{refreshToken}}", client_id: "{{clientId}}", client_secret: "{{clientSecret}}" });
  assert.deepEqual(le.fields, { clientId: "xthingshome-client-id", clientSecret: "xthingshome-client-secret", refreshToken: "xthingshome-refresh-token" });
  assert.equal(le.tokenPath, "data.access_token");
  assert.equal(le.expiresInPath, "data.expires_in");
  assert.equal(le.refreshSkewSeconds, 300);
  assert.deepEqual(skill.setup.secrets.map((s) => s.name), ["xthingshome-client-id", "xthingshome-client-secret", "xthingshome-refresh-token"]);
  const req = skill.requiredConnections.find((r) => r.requirementSlug === "api-key");
  assert.deepEqual(req.fieldShape.fields.map((f) => [f.name, f.sensitive, f.required]), [["clientId", false, true], ["clientSecret", true, true], ["refreshToken", true, true]]);
  assert.equal(req.fieldShape.fields.find((f) => f.name === "refreshToken").secretName, "xthingshome-refresh-token");
  const oauthReq = skill.requiredConnections.find((r) => r.requirementSlug === "oauth");
  assert.equal(oauthReq.connectionAuthenticationType, "oauth2");
  assert.deepEqual(oauthReq.fieldShape.fields, []);
});

// ---------------------------------------------------------------------------
// connection recipe
// ---------------------------------------------------------------------------

test("recipe: oauth2 method first (member, scope openapi, own-client prerequisite with client_id/client_secret, reconnect oauth), api_key method second with the three fields; per-user sharing; POST /action test probe documented", () => {
  const [oauth, apiKey] = recipe.methods;
  assert.equal(oauth.id, "oauth");
  assert.equal(oauth.authType, "oauth2");
  assert.equal(oauth.audience, "member");
  assert.deepEqual(oauth.scopes, ["openapi"]);
  assert.equal(oauth.reconnect, "oauth");
  const p = oauth.prerequisites[0];
  assert.equal(p.tier, "user");
  assert.deepEqual(p.fields.map((f) => [f.name, f.sensitive]), [["client_id", false], ["client_secret", true]]);
  assert.ok(p.summary.includes("Bridge UB01"));
  assert.ok(p.steps.some((s) => /callback URL/.test(s)));
  assert.equal(oauth.test.method, "POST");
  assert.equal(oauth.test.path, "/action");
  assert.equal(oauth.test.baseUrl, "https://api.u-tec.com");
  assert.equal(oauth.test.expect.status, 200);
  assert.match(oauth.test.expect.note, /Uhome\.User/);
  assert.match(oauth.test.expect.note, /carries no body/);

  assert.equal(apiKey.id, "api-key");
  assert.equal(apiKey.authType, "api_key");
  assert.deepEqual(apiKey.fields.map((f) => [f.name, f.sensitive, f.required]), [["clientId", false, true], ["clientSecret", true, true], ["refreshToken", true, true]]);
  assert.equal(apiKey.tokenExchange.tokenUrl, "https://oauth.u-tec.com/token");
  assert.ok(apiKey.steps.some((s) => /auth-helper/.test(s) && /never in the MarvinOS sandbox/i.test(s)));
  assert.ok(apiKey.steps.some((s) => /rotates the refresh token/.test(s)));

  assert.equal(recipe.sharing.default, "user");
  assert.match(recipe.agentGuidance, /Never ask the user to paste/);
  assert.match(recipe.agentGuidance, /Bridge UB01/);
  assert.match(recipe.agentGuidance, /--allow-write/);
});

test("recipe field formats: clientId / clientSecret / refreshToken accept opaque values, reject short or spaced ones", () => {
  const re = (name) => new RegExp(recipe.methods[1].fields.find((f) => f.name === name).format);
  assert.match("a1b2c3d4e5f6", re("clientId"));
  assert.match("  a1b2c3d4e5f6  ", re("clientId"));
  assert.doesNotMatch("short", re("clientId"));
  assert.doesNotMatch("has space here", re("clientId"));
  assert.match("s3cr3t-s3cr3t", re("clientSecret"));
  assert.doesNotMatch("short", re("clientSecret"));
  assert.match("rt_0123456789abcdef0123456789", re("refreshToken"));
  assert.doesNotMatch("tooshort", re("refreshToken"));
  assert.doesNotMatch("", re("refreshToken"));
});

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

test("buildEnvelope: header {namespace, name, messageId uuid v4, payloadVersion '1'} + payload; messageId is fresh per call", () => {
  const a = xh.buildEnvelope("Uhome.User", "Get", {});
  const b = xh.buildEnvelope("Uhome.Device", "Discovery");
  assert.deepEqual(Object.keys(a), ["header", "payload"]);
  assert.equal(a.header.namespace, "Uhome.User");
  assert.equal(a.header.name, "Get");
  assert.equal(a.header.payloadVersion, "1");
  assert.match(a.header.messageId, UUID_RE);
  assert.notEqual(a.header.messageId, b.header.messageId);
  assert.deepEqual(a.payload, {});
  assert.deepEqual(b.payload, {});
  assert.equal(xh.buildEnvelope("x", "y", {}, { messageId: "fixed" }).header.messageId, "fixed");
  assert.deepEqual(xh.buildCommand(DEV, "st.lock", "setMode", { mode: 1 }), { devices: [{ id: DEV, command: { capability: "st.lock", name: "setMode", arguments: { mode: 1 } } }] });
  assert.deepEqual(xh.buildCommand(DEV, "st.lock", "lock"), { devices: [{ id: DEV, command: { capability: "st.lock", name: "lock" } }] });
});

test("classifyResponse: payload.error (INVALID_TOKEN → auth), top-level {code,message}, per-device errors, not-an-envelope", () => {
  const hdr = { namespace: "Uhome.Device", name: "Query", messageId: "m", payloadVersion: "1" };
  let r = xh.classifyResponse({ header: hdr, payload: { devices: [] } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.deviceErrors, []);
  r = xh.classifyResponse({ header: hdr, payload: { error: { code: "INVALID_TOKEN", message: "expired" } } });
  assert.equal(r.ok, false);
  assert.equal(r.code, "INVALID_TOKEN");
  assert.equal(r.auth, true);
  r = xh.classifyResponse({ header: hdr, payload: { error: { code: "INVALID_PARAMETER", message: "bad" } } });
  assert.equal(r.ok, false);
  assert.equal(r.auth, false);
  r = xh.classifyResponse({ code: 401, message: "Unauthorized" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "401");
  assert.equal(r.auth, true);
  r = xh.classifyResponse({ code: 5001, message: "system busy" });
  assert.equal(r.ok, false);
  assert.equal(r.auth, false);
  r = xh.classifyResponse({ header: hdr, payload: { devices: [{ id: DEV, error: { code: "DEVICE_OFFLINE", message: "Device is offline" } }] } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.deviceErrors, [{ id: DEV, code: "DEVICE_OFFLINE", message: "Device is offline" }]);
  r = xh.classifyResponse([1, 2]);
  assert.equal(r.code, "NOT_AN_ENVELOPE");
  r = xh.classifyResponse({ raw: "<html>" });
  assert.equal(r.code, "NOT_AN_ENVELOPE");
});

test("statesToObject / isLock / deferredSeconds: lockState, lockMode label, doorState from sensorState or doorState, battery 1-5, online, deferred capped at 10", () => {
  const s = xh.statesToObject([
    { capability: "st.lock", name: "lockState", value: "Locked" },
    { capability: "st.lock", name: "lockMode", value: 1 },
    { capability: "st.doorSensor", name: "sensorState", value: "Closed" },
    { capability: "st.batteryLevel", name: "level", value: 4 },
    { capability: "st.healthCheck", name: "status", value: "Online" },
    { capability: "st.switch", name: "switch", value: "on" },
  ]);
  assert.equal(s.lockState, "Locked");
  assert.equal(s.lockMode, "passage");
  assert.equal(s.doorState, "Closed");
  assert.equal(s.battery, 4);
  assert.equal(s.online, true);
  assert.equal(s["st.switch.switch"], "on");
  assert.equal(xh.statesToObject([{ capability: "st.doorSensor", name: "doorState", value: "Open" }, { capability: "st.healthCheck", name: "status", value: "Offline" }]).doorState, "Open");
  assert.equal(xh.statesToObject([{ capability: "st.healthCheck", name: "status", value: "Offline" }]).online, false);
  assert.equal(xh.isLock({ handleType: "utec-lock" }), true);
  assert.equal(xh.isLock({ handleType: "utec-lock-sensor" }), true);
  assert.equal(xh.isLock({ handleType: "utec-dimmer", category: "Light" }), false);
  assert.equal(xh.isLock({ category: "SmartLock" }), true);
  assert.equal(xh.isLock({ capabilities: ["st.lock", "st.batteryLevel"] }), true);
  assert.equal(xh.deferredSeconds({ devices: [{ id: DEV, states: [{ capability: "st.deferredResponse", name: "seconds", value: 20 }] }] }, DEV), 10);
  assert.equal(xh.deferredSeconds({ devices: [{ id: DEV, states: [{ capability: "st.deferredResponse", name: "seconds", value: 5 }] }] }, DEV), 5);
  assert.equal(xh.deferredSeconds({ devices: [{ id: DEV, states: [{ capability: "st.lock", name: "lockState", value: "Locked" }] }] }, DEV), 0);
  assert.equal(xh.deferredSeconds({ devices: [] }, DEV), 0);
});

test("buildLockUser: pin stays a string (leading zeros), days → weeks ints (sun=0), --time → timerange, --from/--to → daterange with 00:00/23:59 defaults, type default normal / temporary with a schedule", () => {
  let u = xh.buildLockUser({ name: "Cleaner", pin: "048213" });
  assert.deepEqual(u, { name: "Cleaner", password: "048213", type: 0 });
  assert.equal(typeof u.password, "string");
  u = xh.buildLockUser({ name: "Cleaner", pin: "048213", from: "2026-01-05", to: "2026-03-31", days: "mon,Wed,fri,sun", time: "08:00-12:00", limit: "20" });
  assert.deepEqual(u, { name: "Cleaner", password: "048213", daterange: ["2026-01-05 00:00", "2026-03-31 23:59"], weeks: [0, 1, 3, 5], timerange: ["08:00", "12:00"], limit: 20, type: 2 });
  u = xh.buildLockUser({ name: "A", pin: "1234", type: "admin" });
  assert.equal(u.type, 3);
  u = xh.buildLockUser({ name: "A", pin: "1234", type: "temporary", from: "2026-01-05 09:30", to: "2026-01-05 17:00" });
  assert.deepEqual(u.daterange, ["2026-01-05 09:30", "2026-01-05 17:00"]);
  assert.deepEqual(xh.parseDays("0,6,saturday"), [0, 6]);
  u = xh.buildLockUser({ pin: "7731" }, { update: true, userId: "8031091" });
  assert.deepEqual(u, { id: 8031091, password: "7731" });
  u = xh.buildLockUser({ name: "Bob" }, { update: true, userId: "5" });
  assert.deepEqual(u, { id: 5, name: "Bob" });
  assert.throws(() => xh.buildLockUser({ name: "x" }), /--name and --pin/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "123" }), /4-8 digits/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "123456789" }), /4-8 digits/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "12a4" }), /4-8 digits/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", type: "owner" }), /--type must be one of/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", type: "normal", days: "mon" }), /--type temporary/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", from: "2026-01-05" }), /--from and --to/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", from: "2026-03-05", to: "2026-01-05" }), /--to must be after/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", from: "05/01/2026", to: "2026-01-06" }), /YYYY-MM-DD/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", days: "funday" }), /not a day/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", time: "8am-noon" }), /HH:mm/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", time: "12:00-08:00" }), /end must be after/);
  assert.throws(() => xh.buildLockUser({ name: "x", pin: "1234", limit: "-1" }), /--limit/);
  assert.throws(() => xh.buildLockUser({}, { update: true, userId: "abc" }), /numeric <userId>/);
  assert.throws(() => xh.buildLockUser({}, { update: true, userId: "5" }), /nothing to send/);
});

test("summariseLockUser: type labels (owner/normal/temporary/admin), schedule summary, limit 0 = unlimited", () => {
  assert.deepEqual(xh.summariseLockUser({ id: 4026531840, name: "Kevin", type: 1, status: 1, sync_status: 1 }), { id: 4026531840, name: "Kevin", type: "owner", schedule: undefined, limit: undefined, status: 1, syncStatus: 1 });
  const s = xh.summariseLockUser({ id: 2, name: "Cleaner", type: 2, daterange: ["2026-01-05 00:00", "2026-03-31 23:59"], weeks: [1, 3, 5], timerange: ["08:00", "12:00"], limit: 20, sync_status: 0 });
  assert.equal(s.type, "temporary");
  assert.equal(s.schedule, "2026-01-05 00:00 → 2026-03-31 23:59 mon,wed,fri 08:00-12:00");
  assert.equal(s.limit, 20);
  assert.equal(s.syncStatus, 0);
  assert.equal(xh.summariseLockUser({ id: 3, type: 0, limit: 0 }).limit, undefined);
});

test("write gate: --allow-write for every write; --confirm additionally for lock, unlock, mode, delete-user", () => {
  assert.deepEqual(xh.CONFIRM_COMMANDS, ["lock", "unlock", "mode", "delete-user"]);
  assert.match(xh.checkWriteGate({}, "add-user"), /--allow-write/);
  assert.equal(xh.checkWriteGate({ "allow-write": true }, "add-user"), null);
  assert.match(xh.checkWriteGate({ "allow-write": true }, "unlock"), /--confirm/);
  assert.match(xh.checkWriteGate({ confirm: true }, "unlock"), /--allow-write/);
  assert.equal(xh.checkWriteGate({ "allow-write": true, confirm: true }, "unlock"), null);
  assert.match(xh.checkWriteGate({ "allow-write": true }, "mode"), /physically/);
  assert.match(xh.checkWriteGate({ "allow-write": true }, "delete-user"), /--confirm/);
  assert.equal(xh.checkWriteGate({ "allow-write": true }, "webhook set"), null);
});

test("inSandbox / token helpers: proxy env detected; form body; wrapped token response unwrapped", () => {
  assert.equal(xh.inSandbox({}), false);
  assert.equal(xh.inSandbox({ MARVINOS_PROXY: "1" }), true);
  assert.equal(xh.inSandbox({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://mbx-proxy:3128" }), true);
  assert.equal(xh.inSandbox({ USE_TRANSPARENT_PROXY: "1" }), true);
  assert.equal(xh.inSandbox({ HTTPS_PROXY: "http://corp-proxy:3128" }), false, "a plain corporate proxy is not the sandbox");
  assert.equal(xh.tokenRequestBody({ grant_type: "authorization_code", code: "c 1", client_id: "id", client_secret: "s&s", redirect_uri: "http://localhost:8765/callback" }), "grant_type=authorization_code&code=c+1&client_id=id&client_secret=s%26s&redirect_uri=http%3A%2F%2Flocalhost%3A8765%2Fcallback");
  const t = xh.unwrapTokenResponse({ code: 0, message: "ok", data: { access_token: "at", refresh_token: "rt", expires_in: 7200, token_type: "Bearer", scope: "openapi" } });
  assert.equal(t.refresh_token, "rt");
  assert.equal(xh.unwrapTokenResponse({ access_token: "at", refresh_token: "rt" }).access_token, "at");
  assert.throws(() => xh.unwrapTokenResponse({ code: 1001, message: "invalid_grant" }), /without access_token.*invalid_grant/);
  assert.equal(xh.OAUTH_AUTHORIZE_URL, "https://oauth.u-tec.com/authorize");
  assert.equal(xh.OAUTH_TOKEN_URL, "https://oauth.u-tec.com/token");
});

// ---------------------------------------------------------------------------
// HTTP layer with a stubbed fetch — envelope, sentinel header, errors, deferred response
// ---------------------------------------------------------------------------

function stubFetch(handler) {
  const calls = [];
  xh.setFetch(async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    const r = handler(url, init, body, calls.length);
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, headers: { get: (k) => (r.headers || {})[k.toLowerCase()] || null }, text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body)) };
  });
  return calls;
}

const okEnvelope = (req, payload) => ({ body: { header: { ...req.header }, payload } });

function captureExit(fn) {
  const origExit = process.exit;
  const origErr = process.stderr.write;
  let stderr = "";
  let code;
  process.exit = (c) => {
    code = c;
    throw new Error(`__exit__${c}`);
  };
  process.stderr.write = (s) => {
    stderr += s;
    return true;
  };
  return fn()
    .then(() => ({ code: undefined, stderr }))
    .catch((e) => {
      if (!/^__exit__/.test(e.message)) throw e;
      return { code, stderr };
    })
    .finally(() => {
      process.exit = origExit;
      process.stderr.write = origErr;
    });
}

function captureStdout(fn) {
  const out = [];
  const origOut = process.stdout.write;
  process.stdout.write = (s) => (out.push(s), true);
  return fn().finally(() => {
    process.stdout.write = origOut;
  }).then(() => out);
}

test("action: POSTs the envelope to https://api.u-tec.com/action with the proxy sentinel, uuid messageId and payloadVersion '1'; returns payload", async () => {
  const calls = stubFetch((url, init, body) => okEnvelope(body, { user: { id: "u1", first_name: "Ada", last_name: "L" } }));
  const res = await xh.action("Uhome.User", "Get", {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.u-tec.com/action");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer proxy-internal");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].body.header.namespace, "Uhome.User");
  assert.equal(calls[0].body.header.name, "Get");
  assert.equal(calls[0].body.header.payloadVersion, "1");
  assert.match(calls[0].body.header.messageId, UUID_RE);
  assert.deepEqual(calls[0].body.payload, {});
  assert.deepEqual(res.payload.user, { id: "u1", first_name: "Ada", last_name: "L" });
});

test("action: HTTP 200 + payload.error is an API error (exit 1); INVALID_TOKEN is auth (exit 4); top-level code/message; 407/401 exit 4; 429 exit 6; not-an-envelope exit 1", async () => {
  stubFetch((u, i, body) => okEnvelope(body, { error: { code: "INVALID_PARAMETER", message: "bad device id" } }));
  let r = await captureExit(() => xh.action("Uhome.Device", "Query", { devices: [{ id: "nope" }] }));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /INVALID_PARAMETER/);

  stubFetch((u, i, body) => okEnvelope(body, { error: { code: "INVALID_TOKEN", message: "token invalid, expired, or malformed" } }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 4);
  assert.match(r.stderr, /Reconnect/);

  stubFetch(() => ({ body: { code: 401, message: "Unauthorized" } }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 4);

  stubFetch(() => ({ status: 407, body: { errorCode: "missing_secret", remedy: "https://marvin/connect" }, headers: { "x-marvinos-proxy-hint": "connect xthingshome" } }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 4);
  assert.match(r.stderr, /proxyHint/);
  assert.match(r.stderr, /Never ask for a secret or token in chat/);

  stubFetch(() => ({ status: 401, body: { code: "INVALID_TOKEN", message: "expired" } }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 4);

  stubFetch(() => ({ status: 429, body: "slow down" }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 6);

  stubFetch(() => ({ body: "<html>gateway</html>" }));
  r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /NOT_AN_ENVELOPE/);
});

test("action: a network error exits 3", async () => {
  xh.setFetch(async () => {
    const e = new Error("fetch failed");
    e.cause = { code: "ECONNRESET" };
    throw e;
  });
  const r = await captureExit(() => xh.action("Uhome.User", "Get"));
  assert.equal(r.code, 3);
  assert.match(r.stderr, /network error/);
});

test("main: unlock with --allow-write --confirm sends st.lock unlock, honours st.deferredResponse (capped 10 s) and re-Queries, printing the resulting state", async () => {
  const slept = [];
  xh.setSleep(async (ms) => slept.push(ms));
  const calls = stubFetch((u, i, body) => {
    if (body.header.name === "Command") return okEnvelope(body, { devices: [{ id: DEV, states: [{ capability: "st.deferredResponse", name: "seconds", value: 20 }] }] });
    if (body.header.name === "Query") return okEnvelope(body, { devices: [{ id: DEV, states: [{ capability: "st.lock", name: "lockState", value: "Unlocked" }, { capability: "st.lock", name: "lockMode", value: 0 }, { capability: "st.batteryLevel", name: "level", value: 3 }, { capability: "st.healthCheck", name: "status", value: "Online" }] }] });
    throw new Error(`unexpected ${body.header.name}`);
  });
  const out = await captureStdout(() => xh.main(["unlock", DEV, "--allow-write", "--confirm", "--compact"]));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.payload, { devices: [{ id: DEV, command: { capability: "st.lock", name: "unlock" } }] });
  assert.deepEqual(calls[1].body.payload, { devices: [{ id: DEV }] });
  assert.ok(slept.includes(10000), `waited 10 s (capped from 20): ${JSON.stringify(slept)}`);
  const parsed = JSON.parse(out[0]);
  assert.deepEqual(parsed.sent, { deviceId: DEV, command: { capability: "st.lock", name: "unlock" } });
  assert.equal(parsed.waitedSeconds, 10);
  assert.equal(parsed.state.lockState, "Unlocked");
  assert.equal(parsed.state.lockMode, "normal");
  assert.equal(parsed.state.battery, 3);
  assert.equal(parsed.state.online, true);
  xh.setSleep(async () => {});
});

test("main: mode passage sends setMode {mode:1}; --no-wait skips the re-Query and reports deferredSeconds", async () => {
  const calls = stubFetch((u, i, body) => okEnvelope(body, { devices: [{ id: DEV, states: [{ capability: "st.deferredResponse", name: "seconds", value: 5 }] }] }));
  const out = await captureStdout(() => xh.main(["mode", DEV, "passage", "--allow-write", "--confirm", "--no-wait", "--compact"]));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.payload.devices[0].command, { capability: "st.lock", name: "setMode", arguments: { mode: 1 } });
  const parsed = JSON.parse(out[0]);
  assert.equal(parsed.deferredSeconds, 5);
  assert.match(parsed.note, /status/);
});

test("main: add-user sends st.lockUser add with a string PIN + schedule, masks the PIN in `sent`, and re-lists users after the deferred wait", async () => {
  const calls = stubFetch((u, i, body) => {
    const cmd = body.payload.devices[0].command;
    if (cmd.name === "add") return okEnvelope(body, { devices: [{ id: DEV, states: [{ capability: "st.deferredResponse", name: "seconds", value: 5 }] }] });
    if (cmd.name === "list") return okEnvelope(body, { devices: [{ id: DEV, users: [{ id: 1, name: "Owner", type: 1 }, { id: 42, name: "Cleaner", type: 2, weeks: [1, 3, 5], timerange: ["08:00", "12:00"], sync_status: 1 }] }] });
    throw new Error("unexpected");
  });
  const out = await captureStdout(() => xh.main(["add-user", DEV, "--name", "Cleaner", "--pin", "048213", "--days", "mon,wed,fri", "--time", "08:00-12:00", "--from", "2026-01-05", "--to", "2026-03-31", "--allow-write", "--compact"]));
  assert.equal(calls.length, 2);
  const sentUser = calls[0].body.payload.devices[0].command.arguments.user;
  assert.equal(sentUser.password, "048213");
  assert.equal(typeof sentUser.password, "string");
  assert.equal(sentUser.type, 2);
  assert.deepEqual(sentUser.weeks, [1, 3, 5]);
  assert.deepEqual(sentUser.daterange, ["2026-01-05 00:00", "2026-03-31 23:59"]);
  assert.equal(calls[1].body.payload.devices[0].command.name, "list");
  const parsed = JSON.parse(out[0]);
  assert.equal(parsed.sent.command.arguments.user.password, "****");
  assert.ok(!out[0].includes("048213"), "PIN never printed");
  assert.deepEqual(parsed.users.map((u) => [u.id, u.type]), [[1, "owner"], [42, "temporary"]]);
});

test("main: delete-user / update-user / webhook set / command payloads", async () => {
  const calls = stubFetch((u, i, body) => okEnvelope(body, body.header.namespace === "Uhome.Configure" ? [] : { devices: [{ id: DEV, states: [] }] }));
  await captureStdout(async () => {
    await xh.main(["delete-user", DEV, "8031091", "--allow-write", "--confirm", "--compact"]);
    await xh.main(["update-user", DEV, "8031091", "--pin", "7731", "--allow-write", "--compact"]);
    await xh.main(["webhook", "set", "--url", "https://hooks.example.com/utec", "--token", "shared-secret-123", "--allow-write", "--compact"]);
    await xh.main(["command", "70:04:1D:35:66:2A", "--capability", "st.switchLevel", "--name", "setLevel", "--args", '{"level":50}', "--allow-write", "--compact"]);
  });
  assert.deepEqual(calls[0].body.payload.devices[0].command, { capability: "st.lockUser", name: "delete", arguments: { id: 8031091 } });
  assert.deepEqual(calls[1].body.payload.devices[0].command, { capability: "st.lockUser", name: "update", arguments: { user: { id: 8031091, password: "7731" } } });
  assert.equal(calls[2].body.header.namespace, "Uhome.Configure");
  assert.equal(calls[2].body.header.name, "Set");
  assert.deepEqual(calls[2].body.payload, { configure: { notification: { access_token: "shared-secret-123", url: "https://hooks.example.com/utec" } } });
  assert.deepEqual(calls[3].body.payload.devices[0], { id: "70:04:1D:35:66:2A", command: { capability: "st.switchLevel", name: "setLevel", arguments: { level: 50 } } });
});

test("main: a per-device DEVICE_OFFLINE error on a write exits 1 with the not-replayed hint", async () => {
  stubFetch((u, i, body) => okEnvelope(body, { devices: [{ id: DEV, error: { code: "DEVICE_OFFLINE", message: "Device is offline and cannot accept commands" } }] }));
  const r = await captureExit(() => captureStdout(() => xh.main(["lock", DEV, "--allow-write", "--confirm"])));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /DEVICE_OFFLINE/);
  assert.match(r.stderr, /not replay/i);
});

test("main: status with no ids discovers locks (skipping non-lock devices) and queries them; devices lists everything with isLock", async () => {
  const calls = stubFetch((u, i, body) => {
    if (body.header.name === "Discovery") return okEnvelope(body, { devices: [
      { id: DEV, name: "Front Door", category: "SmartLock", handleType: "utec-lock-sensor", deviceInfo: { manufacturer: "U-tec", model: "U-Bolt-PRO-WIFI", hwVersion: "1" } },
      { id: "70:04:1D:35:66:2A", name: "switch1", category: "SmartSwitch", handleType: "utec-dimmer", deviceInfo: { model: "US01" } },
    ] });
    if (body.header.name === "Query") return okEnvelope(body, { devices: [{ id: DEV, states: [{ capability: "st.lock", name: "lockState", value: "Locked" }, { capability: "st.doorSensor", name: "sensorState", value: "Closed" }, { capability: "st.batteryLevel", name: "level", value: 5 }, { capability: "st.healthCheck", name: "status", value: "Online" }] }] });
    throw new Error("unexpected");
  });
  let out = await captureStdout(() => xh.main(["status", "--compact"]));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.payload, { devices: [{ id: DEV }] });
  let parsed = JSON.parse(out[0]);
  assert.equal(parsed.count, 1);
  assert.deepEqual(parsed.items[0], { id: DEV, name: "Front Door", model: "U-Bolt-PRO-WIFI", lockState: "Locked", doorState: "Closed", battery: 5, online: true });
  out = await captureStdout(() => xh.main(["devices", "--compact"]));
  parsed = JSON.parse(out[0]);
  assert.deepEqual(parsed.items.map((d) => [d.id, d.isLock, d.model]), [[DEV, true, "U-Bolt-PRO-WIFI"], ["70:04:1D:35:66:2A", false, "US01"]]);
  out = await captureStdout(() => xh.main(["devices", "--locks", "--compact"]));
  assert.equal(JSON.parse(out[0]).count, 1);
});

// ---------------------------------------------------------------------------
// CLI process-level behaviour (no network: the gate / usage checks fire first)
// ---------------------------------------------------------------------------

test("CLI: refuses writes without --allow-write (exit 5), physical writes without --confirm (exit 5), usage errors exit 2, --help exits 0 and lists every command", () => {
  let r = run(["add-user", DEV, "--name", "A", "--pin", "1234"]);
  assert.equal(r.status, 5);
  assert.match(r.stderr, /--allow-write/);
  for (const args of [["lock", DEV], ["unlock", DEV], ["mode", DEV, "passage"], ["delete-user", DEV, "5"]]) {
    r = run([...args, "--allow-write"]);
    assert.equal(r.status, 5, args.join(" "));
    assert.match(r.stderr, /--confirm/);
  }
  r = run(["command", DEV, "--capability", "st.lock", "--name", "unlock", "--allow-write"]);
  assert.equal(r.status, 5);
  r = run(["webhook", "set", "--url", "https://x.example/y", "--token", "abcdefgh"]);
  assert.equal(r.status, 5);
  r = run(["mode", DEV, "open", "--allow-write", "--confirm"]);
  assert.equal(r.status, 2);
  r = run(["add-user", DEV, "--name", "A", "--pin", "12", "--allow-write"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /4-8 digits/);
  r = run(["user", DEV, "abc"]);
  assert.equal(r.status, 2);
  r = run(["users"]);
  assert.equal(r.status, 2);
  r = run(["nope"]);
  assert.equal(r.status, 2);
  r = run(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
  for (const cmd of ["me", "devices", "status", "users", "user", "lock", "unlock", "mode", "add-user", "update-user", "delete-user", "webhook set", "command", "auth-helper"]) {
    assert.ok(r.stdout.includes(`  ${cmd} `) || r.stdout.includes(`  ${cmd}\n`), `help lists ${cmd}`);
  }
});

test("CLI: auth-helper refuses to run in the sandbox (exit 5) and needs --client-id/--client-secret locally (exit 2)", () => {
  let r = run(["auth-helper", "--client-id", "a", "--client-secret", "b"], { MARVINOS_SANDBOX: "1" });
  assert.equal(r.status, 5);
  assert.match(r.stderr, /own machine/);
  const clean = { MARVINOS_PROXY: "", MARVINOS_SANDBOX: "", OPENCLAW_SANDBOX: "", USE_TRANSPARENT_PROXY: "", NODE_USE_ENV_PROXY: "", HTTPS_PROXY: "", https_proxy: "" };
  r = run(["auth-helper"], clean);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--client-id/);
  r = run(["auth-helper", "--client-id", "a", "--client-secret", "b", "--redirect-uri", "https://example.com/cb"], clean);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /localhost/);
});

test("CLI never carries a credential: only the Bearer proxy-internal sentinel on API calls; every API call targets https://api.u-tec.com/action; the token endpoint is only used by auth-helper", () => {
  const src = fs.readFileSync(CLI, "utf8");
  assert.equal(xh.AUTH_SENTINEL, "Bearer proxy-internal");
  assert.equal(xh.API_BASE, "https://api.u-tec.com");
  assert.equal(xh.ACTION_PATH, "/action");
  assert.doesNotMatch(src, /process\.env\.[A-Z_]*(TOKEN|KEY|SECRET)/, "no token from the environment");
  assert.match(src, /`\$\{API_BASE\}\$\{ACTION_PATH\}`/, "every API call goes to https://api.u-tec.com/action");
  assert.equal((src.match(/fetchImpl\(OAUTH_TOKEN_URL/g) || []).length, 1, "the token endpoint is called in exactly one place (auth-helper)");
  assert.match(src, /inSandbox\(\)\)\s*\{\s*fail\(/, "auth-helper refuses in the sandbox");
  assert.doesNotMatch(src, /"Uhome\.User",\s*"Logout"/, "no Logout (unlink) command exposed");
});
