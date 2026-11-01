import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginTables, scanCodexPlugins } from "../src/codex-plugins.mjs";
import { safeReport } from "../src/discovery.mjs";

const CONFIG = `model = "gpt-5"
# [plugins."commented@market"]
[plugins."figma@openai-curated"]
enabled = true # trailing comment

[plugins."figma@openai-curated".mcp_servers.figma]
enabled = false

[plugins."off@openai-bundled"]
enabled = false

[plugins."figma@other-market"]

[projects."/private/project"]
trust_level = "trusted"
instructions = """
[plugins."fake@market"]
"""
`;

async function codexHome(t, config = CONFIG) {
  const home = await mkdtemp(join(tmpdir(), "nestra-codex-plugins-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, "config.toml"), config);
  return home;
}

async function addPlugin(home, marketplace, name, version, mcp) {
  const dir = join(home, "plugins", "cache", marketplace, name, version);
  await mkdir(join(dir, ".codex-plugin"), { recursive: true });
  await writeFile(join(dir, ".codex-plugin", "plugin.json"), JSON.stringify({ name, version }));
  if (mcp !== undefined)
    await writeFile(join(dir, ".mcp.json"), typeof mcp === "string" ? mcp : JSON.stringify(mcp));
  return dir;
}

const byName = (scope, type, name) =>
  scope.integrations.filter((i) => i.integrationType === type && i.name === name);

test("parses only plugin tables, skipping sub-tables, comments and multi-line strings", () => {
  assert.deepEqual(
    parsePluginTables(CONFIG).map(({ id, enabled }) => [id, enabled]),
    [
      ["figma@openai-curated", true],
      ["off@openai-bundled", false],
      ["figma@other-market", null],
    ],
  );
});

test("unsupported or hostile plugin syntax is refused instead of guessed", () => {
  for (const config of [
    'plugins = { "a@b" = { enabled = true } }',
    'plugins."a@b".enabled = true',
    "[plugins]\n",
    '[plugins."a@b"]\nenabled = "yes"',
    '[plugins."../escape@market"]',
    '[plugins."a/b@market"]',
    '[plugins."no-marketplace"]',
    '[plugins."a@b"]\n[plugins."a@b"]',
  ])
    assert.throws(() => parsePluginTables(config), /INVALID_CONFIG/, config);
});

test("reports plugins and their MCP servers without secrets, disabled plugins disable servers", async (t) => {
  const home = await codexHome(t);
  await addPlugin(home, "openai-curated", "figma", "1.0.0", {
    mcpServers: {
      figma: {
        type: "http",
        url: "https://user:URL_SECRET@mcp.figma.com/mcp?token=QUERY_SECRET",
        http_headers: { Authorization: "HEADER_SECRET" },
      },
    },
  });
  await addPlugin(home, "openai-bundled", "off", "2.0.0", {
    mcpServers: {
      local: { command: "/bin/DO_NOT_EXECUTE", args: ["ARG_SECRET"], env: { KEY: "ENV_SECRET" }, enabled: true },
    },
  });
  const scope = await scanCodexPlugins(home);
  assert.equal(scope.outcome, "success");
  const text = JSON.stringify(scope);
  for (const secret of ["URL_SECRET", "QUERY_SECRET", "HEADER_SECRET", "ARG_SECRET", "ENV_SECRET", "DO_NOT_EXECUTE", home, "figma.com/mcp"])
    assert.ok(!text.includes(secret), secret);
  assert.equal(byName(scope, "plugin", "figma")[0].status, "enabled");
  const [server] = byName(scope, "MCP", "figma");
  assert.equal(server.serverUrl, "https://mcp.figma.com");
  assert.equal(server.transport, "HTTP");
  assert.equal(byName(scope, "plugin", "off")[0].status, "disabled");
  assert.equal(byName(scope, "MCP", "local")[0].status, "disabled");
  assert.equal(byName(scope, "MCP", "local")[0].transport, "stdio");
});

test("same plugin and server names in two marketplaces get distinct keys", async (t) => {
  const home = await codexHome(t);
  const mcp = { mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } } };
  await addPlugin(home, "openai-curated", "figma", "1.0.0", mcp);
  await addPlugin(home, "other-market", "figma", "1.0.0", mcp);
  const scope = await scanCodexPlugins(home);
  const keys = scope.integrations.map((i) => i.integrationKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(byName(scope, "plugin", "figma").length, 2);
  assert.equal(byName(scope, "plugin", "figma")[1].status, "unknown");
  safeReport({
    scanId: "22222222-2222-4222-8222-222222222222",
    deviceId: "11111111-1111-4111-8111-111111111111",
    scopes: [scope],
  });
});

test("uses the newest cached version and ignores plugins without a manifest", async (t) => {
  const home = await codexHome(t);
  const old = await addPlugin(home, "openai-curated", "figma", "1.0.0", {
    mcpServers: { legacy: { url: "https://old.example.test" } },
  });
  await utimes(join(old, ".codex-plugin", "plugin.json"), new Date(0), new Date(0));
  const current = await addPlugin(home, "openai-curated", "figma", "2.0.0", {
    mcpServers: { figma: { url: "https://mcp.figma.com/mcp" } },
  });
  await symlink(current, join(home, "plugins", "cache", "openai-curated", "figma", "latest"));
  await mkdir(join(home, "plugins", "cache", "openai-curated", "figma", "partial"));
  const scope = await scanCodexPlugins(home);
  assert.equal(scope.outcome, "success");
  assert.deepEqual(byName(scope, "MCP", "legacy"), []);
  assert.equal(byName(scope, "MCP", "figma").length, 1);
});

test("a cache entry resolving outside the cache fails the scope", async (t) => {
  const home = await codexHome(t);
  const outside = await mkdtemp(join(tmpdir(), "nestra-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(home, "plugins", "cache", "openai-curated", "figma"), { recursive: true });
  await symlink(outside, join(home, "plugins", "cache", "openai-curated", "figma", "1.0.0"));
  const scope = await scanCodexPlugins(home);
  assert.equal(scope.outcome, "failed");
  assert.deepEqual(scope.integrations, []);
});

test("malformed plugin MCP files and missing configuration fail; a missing cache still lists plugins", async (t) => {
  const malformed = await codexHome(t);
  await addPlugin(malformed, "openai-curated", "figma", "1.0.0", "{not json");
  assert.equal((await scanCodexPlugins(malformed)).outcome, "failed");
  const unwrapped = await codexHome(t);
  await addPlugin(unwrapped, "openai-curated", "figma", "1.0.0", { figma: { url: "https://x.test" } });
  assert.equal((await scanCodexPlugins(unwrapped)).outcome, "failed");
  const noCache = await codexHome(t);
  const scope = await scanCodexPlugins(noCache);
  assert.equal(scope.outcome, "success");
  assert.equal(scope.integrations.length, 3);
  assert.ok(scope.integrations.every((i) => i.integrationType === "plugin"));
  const missing = await scanCodexPlugins(join(noCache, "absent"));
  assert.equal(missing.outcome, "failed");
  assert.equal(missing.errorCode, "INVALID_CONFIG");
});
