import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { login, run, parseConfig } from "../src/commands.mjs";
import { needsRotation } from "../src/credential.mjs";
import { pickScopes, parseStoredScopes } from "../src/scopes.mjs";
import { loadConfig, saveConfig, withLock } from "../src/store.mjs";
import { parseEndpoint } from "../src/transport.mjs";
import { readSecret } from "../src/secret-input.mjs";

const deviceId = "11111111-1111-4111-8111-111111111111";
const pasted = `nestra_ai_${"a".repeat(64)}`;
const rotated = `nestra_ai_${"b".repeat(64)}`;
const fixture = new URL("./fixtures/claude.json", import.meta.url).pathname;
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "nestra-agent-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "nestra", "agent.json");
}

/** Fake API: records calls and answers rotation and sync like the server contract. */
function fakeApi(overrides = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const route = new URL(url).pathname.split("/").pop();
    calls.push({ route, url: String(url), init });
    const status = overrides[route] ?? 200;
    const body =
      route === "token"
        ? { deviceId, token: rotated, expiresAt: inDays(7) }
        : { observed: 2, failedScopes: 0, secret: "SERVER_DIAGNOSTIC" };
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

const stderr = () => {
  const lines = [];
  return { lines, write: (line) => lines.push(line) };
};

const stored = (expiresAt) => ({
  version: 1,
  endpoint: "https://nestra.example.test",
  deviceId,
  token: pasted,
  expiresAt,
  scopes: { "claude-user": fixture },
});

test("login reads the credential from stdin, renews it at once and stores it privately", async (t) => {
  const path = await workspace(t);
  const api = fakeApi();
  const err = stderr();
  await login(
    { "device-id": deviceId, sync: "https://nestra.example.test", "claude-user": fixture, config: path },
    { fetch: api.fetch, readSecret: async () => pasted, stderr: err },
  );
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].url, "https://nestra.example.test/api/v1/integrations/ai-inventory/agent/token");
  assert.equal(api.calls[0].init.headers.authorization, `Bearer ${pasted}`);
  assert.equal(api.calls[0].init.redirect, "error");
  const config = JSON.parse(await readFile(path, "utf8"));
  assert.equal(config.token, rotated);
  assert.deepEqual(config.scopes, { "claude-user": fixture });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(path, ".."))).mode & 0o777, 0o700);
  assert.ok(!err.lines.join("").includes("nestra_ai_"));
});

test("login refuses missing scopes, bad endpoints and malformed credentials before any request", async (t) => {
  const path = await workspace(t);
  const api = fakeApi();
  const base = { "device-id": deviceId, sync: "https://nestra.example.test", config: path };
  const deps = { fetch: api.fetch, readSecret: async () => pasted, stderr: stderr() };
  await assert.rejects(login(base, deps), /at least one authorised scope/);
  await assert.rejects(login({ ...base, "claude-user": fixture, sync: "http://remote.test" }, deps), /HTTPS/);
  await assert.rejects(
    login({ ...base, "claude-user": fixture }, { ...deps, readSecret: async () => "nope" }),
    /token required/,
  );
  assert.equal(api.calls.length, 0);
});

test("run syncs stored scopes without renewing a fresh credential", async (t) => {
  const path = await workspace(t);
  await saveConfig(path, stored(inDays(6)));
  const api = fakeApi();
  const err = stderr();
  await run({ config: path }, { fetch: api.fetch, stderr: err });
  assert.deepEqual(api.calls.map((c) => c.route), ["sync"]);
  const report = JSON.parse(api.calls[0].init.body);
  assert.equal(report.deviceId, deviceId);
  assert.equal(report.scopes[0].outcome, "success");
  assert.match(err.lines.join(""), /2 integration\(s\), 0 failed/);
  assert.ok(!err.lines.join("").includes("SERVER_DIAGNOSTIC"));
});

test("run renews a credential close to expiry and persists it before syncing", async (t) => {
  const path = await workspace(t);
  await saveConfig(path, stored(inDays(2)));
  const api = fakeApi();
  await run({ config: path }, { fetch: api.fetch, stderr: stderr() });
  assert.deepEqual(api.calls.map((c) => c.route), ["token", "sync"]);
  assert.equal(api.calls[1].init.headers.authorization, `Bearer ${rotated}`);
  assert.equal(JSON.parse(await readFile(path, "utf8")).token, rotated);
});

test("a failed renewal keeps the stored credential and reports a fixed message", async (t) => {
  const path = await workspace(t);
  await saveConfig(path, stored(inDays(1)));
  await assert.rejects(
    run({ config: path }, { fetch: fakeApi({ token: 401 }).fetch, stderr: stderr() }),
    /enroll the device again/,
  );
  await assert.rejects(
    run({ config: path }, { fetch: fakeApi({ token: 503 }).fetch, stderr: stderr() }),
    /HTTP 503/,
  );
  assert.equal(JSON.parse(await readFile(path, "utf8")).token, pasted);
});

test("credential files readable by other users or edited into invalid shapes are refused", async (t) => {
  const path = await workspace(t);
  await assert.rejects(loadConfig(path), /run nestra-agent login first/);
  await saveConfig(path, stored(inDays(6)));
  await chmod(path, 0o644);
  await assert.rejects(loadConfig(path), /chmod 600/);
  await assert.rejects(run({ config: path }, { fetch: fakeApi().fetch }), /chmod 600/);
  assert.throws(() => parseConfig({ ...stored(null), token: "x" }), /Invalid agent configuration/);
  assert.throws(() => parseConfig({ ...stored(null), endpoint: "http://remote.test" }), /HTTPS/);
  assert.throws(() => parseStoredScopes({ home: "/" }), /Invalid stored scopes/);
});

test("concurrent runs are serialized by a lock file", async (t) => {
  const path = await workspace(t);
  await withLock(path, async () => {
    await assert.rejects(withLock(path, async () => {}), /in progress/);
  });
  await withLock(path, async () => {});
});

test("scopes are explicit, absolute and paired when required", () => {
  assert.throws(() => pickScopes({}), /at least one authorised scope/);
  assert.throws(() => pickScopes({ "project-root": "/p" }), /at least one authorised scope/);
  assert.throws(() => pickScopes({ "claude-local": "x.json" }), /project-root required/);
  const scopes = pickScopes({ "claude-project": ["relative/.mcp.json"], unrelated: "x" });
  assert.ok(scopes["claude-project"][0].startsWith("/"));
  assert.equal(scopes.unrelated, undefined);
});

test("renewal window and endpoint validation", () => {
  assert.equal(needsRotation({ expiresAt: inDays(4) }), false);
  assert.equal(needsRotation({ expiresAt: inDays(2) }), true);
  assert.equal(needsRotation({ expiresAt: null }), true);
  assert.equal(parseEndpoint("http://localhost:4001/ignored"), "http://localhost:4001");
  for (const bad of ["https://u:p@x.test", "https://x.test/?a=1", "ftp://x.test", "nope"])
    assert.throws(() => parseEndpoint(bad), /HTTPS/);
});

test("piped secrets are trimmed and bounded", async () => {
  assert.equal(await readSecret(Readable.from([`${pasted}\n`])), pasted);
  await assert.rejects(readSecret(Readable.from(["x".repeat(2000)])), /too long/);
});

test("the stored file never needs the token in arguments or environment", async (t) => {
  const path = await workspace(t);
  await saveConfig(path, stored(inDays(6)));
  const api = fakeApi();
  const previous = process.env.NESTRA_AGENT_TOKEN;
  delete process.env.NESTRA_AGENT_TOKEN;
  try {
    await run({ config: path }, { fetch: api.fetch, stderr: stderr() });
  } finally {
    if (previous !== undefined) process.env.NESTRA_AGENT_TOKEN = previous;
  }
  assert.equal(api.calls[0].init.headers.authorization, `Bearer ${pasted}`);
});
