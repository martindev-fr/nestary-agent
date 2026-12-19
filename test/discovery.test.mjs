import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  extract,
  scanFile,
  scanCodex,
  origin,
  claudeConfig,
} from "../src/discovery.mjs";
const fixture = new URL("./fixtures/claude.json", import.meta.url);
test("allowlist excludes secrets from URLs, headers, env, args and account fields", async () => {
  const report = await scanFile("claude_code", fixture.pathname);
  assert.equal(report.outcome, "success");
  // Top-level servers, then local-scope servers of every project; project paths stay out.
  assert.deepEqual(report.integrations.map((i) => i.name), ["github", "local", "project", "private"]);
  const text = JSON.stringify(report);
  for (const secret of [
    "URL_SECRET",
    "SECRET_PATH",
    "QUERY_SECRET",
    "FRAGMENT_SECRET",
    "HEADER_SECRET",
    "ENV_SECRET",
    "ARG_SECRET",
    "ACCOUNT_SECRET",
    "DO_NOT_EXECUTE",
    "/private/project",
  ])
    assert.ok(!text.includes(secret), secret);
  assert.equal(report.integrations[0].serverUrl, "https://example.test");
  assert.equal(report.integrations[0].status, "disabled");
  assert.equal(report.integrations[1].transport, "stdio");
});
test("project-local selection does not enumerate other projects", async () => {
  const data = JSON.parse(await readFile(fixture, "utf8"));
  assert.deepEqual(
    claudeConfig(data, "/authorised/project").map((i) => i.name),
    ["project"],
  );
  assert.throws(() => claudeConfig(data, "/absent"));
});
test("invalid URL schemes and interpolation are omitted", () => {
  for (const value of [
    "file:///secret",
    "https://${TOKEN}.example.test/path",
    "not a url",
    null,
  ])
    assert.equal(origin(value), null);
});
test("malformed scopes fail rather than reporting a successful empty scan", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nestra-test-"));
  try {
    const path = join(dir, "config.json");
    await writeFile(path, '{"mcpServers":{"x":null}}');
    assert.equal((await scanFile("claude_code", path)).outcome, "failed");
    await writeFile(path, '{"mcpServers":{}}');
    assert.equal((await scanFile("claude_code", path)).outcome, "success");
    assert.equal(
      (await scanFile("claude_code", join(dir, "absent"))).outcome,
      "failed",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("Codex JSON capability probe and transport extraction use fixed commands", async () => {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push([command, args]);
    assert.equal(options.shell, false);
    assert.notEqual(options.cwd, process.cwd());
    return {
      stdout:
        args[0] === "--version"
          ? "codex-cli 0.163.0\n"
          : args.includes("--help")
            ? "--json"
            : JSON.stringify([
                {
                  name: "github",
                  enabled: true,
                  transport: {
                    type: "streamable_http",
                    url: "https://example.test/token",
                  },
                  env: { KEY: "SECRET" },
                },
              ]),
    };
  };
  const result = await scanCodex(tmpdir(), run);
  assert.equal(result.outcome, "success");
  assert.equal(result.integrations[0].clientVersion, "0.163.0");
  assert.equal(result.integrations[0].transport, "HTTP");
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.deepEqual(
    calls.map((c) => c[1]),
    [["--version"], ["mcp", "list", "--help"], ["mcp", "list", "--json"]],
  );
});
test("missing CLI and unsupported JSON do not fail the entire scan", async () => {
  const missing = await scanCodex(tmpdir(), async () => {
    throw Object.assign(new Error("SECRET"), { code: "ENOENT" });
  });
  assert.equal(missing.outcome, "unavailable");
  assert.ok(!JSON.stringify(missing).includes("SECRET"));
  const unsupported = await scanCodex(tmpdir(), async () => ({
    stdout: "old version",
  }));
  assert.equal(unsupported.outcome, "failed");
});
test("keys are stable and command changes cannot leak arguments", () => {
  const a = extract(
    "github",
    { command: "one", args: ["SECRET"] },
    "configuration",
  );
  const b = extract("github", { command: "two" }, "configuration");
  assert.equal(a.integrationKey, b.integrationKey);
});

test("retry report reconstruction drops arbitrary fields before output or upload", async () => {
  const { safeReport } = await import("../src/discovery.mjs");
  const input = {
    scanId: "11111111-1111-4111-8111-111111111111",
    deviceId: "22222222-2222-4222-8222-222222222222",
    token: "TOP_SECRET",
    scopes: [
      {
        platform: "codex",
        scopeId: "a".repeat(64),
        outcome: "success",
        errorCode: null,
        rawConfig: "SCOPE_SECRET",
        integrations: [
          {
            ...extract("github", { command: "node" }, "configuration"),
            headers: { Authorization: "HEADER_SECRET" },
          },
        ],
      },
    ],
  };
  const result = safeReport(input);
  assert.ok(!JSON.stringify(result).includes("SECRET"));
  assert.equal(result.scopes[0].integrations[0].name, "github");
  input.scopes[0].integrations[0].serverUrl = "https://example.test/SECRET";
  assert.throws(() => safeReport(input));
});
