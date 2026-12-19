import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listClaudePlugins, scanClaudePlugins } from "../src/claude-plugins.mjs";
import { safeReport } from "../src/discovery.mjs";

async function claudeHome(t, { installed, settings } = {}) {
  const home = await mkdtemp(join(tmpdir(), "nestra-claude-plugins-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "plugins"), { recursive: true });
  if (installed !== undefined)
    await writeFile(join(home, "plugins", "installed_plugins.json"), typeof installed === "string" ? installed : JSON.stringify(installed));
  if (settings !== undefined) await writeFile(join(home, "settings.json"), JSON.stringify(settings));
  return home;
}

async function addPlugin(home, marketplace, name, version, mcp) {
  const dir = join(home, "plugins", "cache", marketplace, name, version);
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  await writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version }));
  if (mcp !== undefined) await writeFile(join(dir, ".mcp.json"), JSON.stringify(mcp));
}

const INSTALLED = {
  version: 2,
  plugins: {
    "stripe@official": [{ scope: "user", installPath: "/IGNORED_PATH", version: "1.0.0" }],
    "off@official": [{ scope: "user", version: "1.0.0" }],
  },
};
const SETTINGS = {
  enabledPlugins: { "stripe@official": true, "off@official": false, "orphan@other": true },
  env: { API_KEY: "SETTINGS_SECRET" },
};

test("merges installed plugins with their enabled state", () => {
  assert.deepEqual(
    listClaudePlugins(INSTALLED, SETTINGS).map(({ id, enabled }) => [id, enabled]),
    [["stripe@official", true], ["off@official", false], ["orphan@other", true]],
  );
  assert.deepEqual(listClaudePlugins(INSTALLED, null).map((p) => p.enabled), [null, null]);
});

test("hostile plugin IDs and shapes are refused", () => {
  for (const id of ["../escape@market", "a/b@market", "no-marketplace"])
    assert.throws(() => listClaudePlugins({ plugins: { [id]: [] } }, null), /INVALID_CONFIG/, id);
  assert.throws(() => listClaudePlugins({ plugins: [] }, null), /INVALID_CONFIG/);
  assert.throws(() => listClaudePlugins(null, { enabledPlugins: [] }), /INVALID_CONFIG/);
});

test("reports plugins and bundled MCP servers without paths or secrets", async (t) => {
  const home = await claudeHome(t, { installed: INSTALLED, settings: SETTINGS });
  await addPlugin(home, "official", "stripe", "1.0.0", {
    mcpServers: { stripe: { type: "http", url: "https://user:URL_SECRET@mcp.stripe.test/mcp?key=QUERY_SECRET" } },
  });
  // Flat form, accepted by Claude Code; a disabled plugin disables its servers.
  await addPlugin(home, "official", "off", "1.0.0", { local: { command: "DO_NOT_EXECUTE", args: ["ARG_SECRET"] } });
  const scope = await scanClaudePlugins(home);
  assert.equal(scope.outcome, "success");
  assert.equal(scope.platform, "claude_code");
  const rows = scope.integrations.map((i) => [i.integrationType, i.name, i.status]);
  assert.deepEqual(rows, [
    ["plugin", "stripe", "enabled"],
    ["MCP", "stripe", "unknown"],
    ["plugin", "off", "disabled"],
    ["MCP", "local", "disabled"],
    ["plugin", "orphan", "enabled"],
  ]);
  assert.equal(scope.integrations[1].serverUrl, "https://mcp.stripe.test");
  const text = JSON.stringify(scope);
  for (const secret of ["URL_SECRET", "QUERY_SECRET", "DO_NOT_EXECUTE", "ARG_SECRET", "SETTINGS_SECRET", "IGNORED_PATH", home])
    assert.ok(!text.includes(secret), secret);
  safeReport({ scanId: "00000000-0000-4000-8000-000000000000", deviceId: "00000000-0000-4000-8000-000000000001", scopes: [scope] });
});

test("malformed files fail the scope; missing files do not", async (t) => {
  const broken = await claudeHome(t, { installed: "{not json" });
  assert.equal((await scanClaudePlugins(broken)).outcome, "failed");
  const empty = await claudeHome(t);
  const scope = await scanClaudePlugins(empty);
  assert.equal(scope.outcome, "success");
  assert.equal(scope.integrations.length, 0);
  const missing = await scanClaudePlugins(join(empty, "absent"));
  assert.equal(missing.outcome, "failed");
  assert.equal(missing.errorCode, "INVALID_CONFIG");
});
