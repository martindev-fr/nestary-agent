import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { extract, hash } from "./discovery.mjs";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PLUGINS = 200;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HEADER = /^\[\s*plugins\s*\.\s*"([^"]+)"\s*\]$/;
const ENABLED = /^enabled\s*=\s*(true|false)$/;

function invalid() {
  return new Error("INVALID_CONFIG");
}

/** Splits `name@marketplace`; both parts become path segments, so traversal characters are refused. */
export function parsePluginId(id) {
  const [name, marketplace, extra] = id.split("@");
  if (extra !== undefined || !SEGMENT.test(name ?? "") || !SEGMENT.test(marketplace ?? ""))
    throw invalid();
  return { id, name, marketplace };
}

/** Removes a trailing comment outside strings; plugin lines never contain '#' inside values. */
function stripComment(line) {
  const index = line.indexOf("#");
  const quoted = index > 0 && (line.slice(0, index).match(/"/g) ?? []).length % 2 === 1;
  return (index === -1 || quoted ? line : line.slice(0, index)).trim();
}

/**
 * Reads only `[plugins."name@marketplace"]` tables and their `enabled` key.
 * Codex does not document this file format, so any plugin syntax not understood
 * fails the scope instead of guessing (a failed scope never stales observations).
 */
export function parsePluginTables(text) {
  const plugins = new Map();
  let current = null;
  let inMultiline = false;
  for (const raw of text.split(/\r?\n/)) {
    // Header-like lines inside multi-line strings must not be read as tables.
    const fences = (raw.match(/"""|'''/g) ?? []).length;
    if (inMultiline || fences % 2 === 1) {
      if (fences % 2 === 1) inMultiline = !inMultiline;
      continue;
    }
    const line = stripComment(raw);
    if (!line) continue;
    if (line.startsWith("[")) {
      current = _openTable(line, plugins);
      continue;
    }
    if (/^plugins\s*[.=]/.test(line)) throw invalid();
    if (current && line.startsWith("enabled")) {
      const match = ENABLED.exec(line);
      if (!match) throw invalid();
      current.enabled = match[1] === "true";
    }
  }
  return [...plugins.values()];
}

function _openTable(line, plugins) {
  const match = HEADER.exec(line);
  if (!match) {
    // Sub-tables of a known plugin (per-server overrides) are skipped; other plugin forms are refused.
    const subTable = /^\[\s*plugins\s*\.\s*"[^"]+"\s*\./.test(line);
    if (!subTable && /^\[\[?\s*plugins\s*[.\]]/.test(line)) throw invalid();
    return null;
  }
  const plugin = parsePluginId(match[1]);
  if (plugins.has(plugin.id)) throw invalid();
  if (plugins.size >= MAX_PLUGINS) throw invalid();
  const entry = { ...plugin, enabled: null };
  plugins.set(plugin.id, entry);
  return entry;
}

export async function readBoundedJson(path) {
  if ((await stat(path)).size > MAX_FILE_BYTES) throw invalid();
  return JSON.parse(await readFile(path, "utf8"));
}

/** Picks the cached plugin version; every candidate must resolve inside the cache root. */
async function findPluginDir(cacheRoot, plugin, manifestDir) {
  let base;
  try {
    base = await realpath(join(cacheRoot, plugin.marketplace, plugin.name));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!base.startsWith(cacheRoot + sep)) throw invalid();
  let newest = null;
  for (const entry of await readdir(base)) {
    const dir = await realpath(join(base, entry));
    if (!dir.startsWith(base + sep)) throw invalid();
    const manifest = await stat(join(dir, manifestDir, "plugin.json")).catch(() => null);
    if (manifest && (!newest || manifest.mtimeMs > newest.mtimeMs))
      newest = { dir, mtimeMs: manifest.mtimeMs };
  }
  return newest?.dir ?? null;
}

/** Plugin MCP servers: only the fixed root `.mcp.json`; manifest pointers are never followed. */
async function readPluginServers(dir, allowFlat) {
  let data;
  try {
    data = await readBoundedJson(join(dir, ".mcp.json"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw invalid();
  }
  // Claude Code also accepts a flat `{ name: config }` file; Codex requires the wrapper.
  const servers = allowFlat && data && !Object.hasOwn(data, "mcpServers") ? data : data?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw invalid();
  return Object.entries(servers);
}

function _statusFor(plugin) {
  return plugin.enabled === false ? "disabled" : plugin.enabled ? "enabled" : "unknown";
}

const CODEX_LAYOUT = { manifestDir: ".codex-plugin", allowFlat: false };

/** One plugin record plus its bundled MCP servers; `layout` names the client's manifest folder. */
export async function describePlugin(cacheRoot, plugin, layout = CODEX_LAYOUT) {
  const status = _statusFor(plugin);
  const record = {
    ...extract(plugin.name, {}, "configuration", null, "plugin"),
    // Keyed by the full ID: the same name can exist in several marketplaces.
    integrationKey: hash(`plugin:${plugin.id}`),
    status,
  };
  const dir = cacheRoot ? await findPluginDir(cacheRoot, plugin, layout.manifestDir) : null;
  const servers = dir ? await readPluginServers(dir, layout.allowFlat) : [];
  const mcp = servers.map(([name, config]) => {
    const server = extract(name, config, "configuration");
    return {
      ...server,
      integrationKey: hash(`MCP:${plugin.id}:${name}`),
      // A disabled plugin disables its servers, whatever their own flag says.
      status: status === "disabled" ? "disabled" : server.status,
    };
  });
  return [record, ...mcp];
}

/** Scans installed Codex plugins declared in `<codexHome>/config.toml`, without executing anything. */
export async function scanCodexPlugins(home) {
  const scope = {
    platform: "codex",
    scopeId: hash(`codex-plugins:${home}`),
    outcome: "failed",
    errorCode: "INVALID_CONFIG",
    integrations: [],
  };
  try {
    const canonical = await realpath(home);
    scope.scopeId = hash(`codex-plugins:${canonical}`);
    const configPath = join(canonical, "config.toml");
    if ((await stat(configPath)).size > MAX_FILE_BYTES) throw invalid();
    const plugins = parsePluginTables(await readFile(configPath, "utf8"));
    const cacheRoot = await realpath(join(canonical, "plugins", "cache")).catch(() => null);
    for (const plugin of plugins)
      scope.integrations.push(...(await describePlugin(cacheRoot, plugin)));
    scope.outcome = "success";
    scope.errorCode = null;
  } catch {
    /* Never return exception text, config content or local paths. */
  }
  return scope;
}
