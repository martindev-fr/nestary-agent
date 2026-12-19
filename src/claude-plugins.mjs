import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { hash } from "./discovery.mjs";
import { describePlugin, parsePluginId, readBoundedJson } from "./codex-plugins.mjs";

const MAX_PLUGINS = 200;
const CLAUDE_LAYOUT = { manifestDir: ".claude-plugin", allowFlat: true };
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);

function invalid() {
  return new Error("INVALID_CONFIG");
}

async function readOptionalJson(path) {
  try {
    return await readBoundedJson(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw invalid();
  }
}

/**
 * Installed plugins come from `plugins/installed_plugins.json`, their state from the
 * `enabledPlugins` map of `settings.json`; a plugin present in only one of them is still reported.
 */
export function listClaudePlugins(installed, settings) {
  if (installed !== null && !isObject(installed?.plugins)) throw invalid();
  const enabled = settings?.enabledPlugins ?? {};
  if (!isObject(enabled)) throw invalid();
  const ids = new Set([...Object.keys(installed?.plugins ?? {}), ...Object.keys(enabled)]);
  if (ids.size > MAX_PLUGINS) throw invalid();
  return [...ids].map((id) => ({
    ...parsePluginId(id),
    enabled: typeof enabled[id] === "boolean" ? enabled[id] : null,
  }));
}

/** Scans Claude Code plugins under `<claudeHome>` (usually ~/.claude), without executing anything. */
export async function scanClaudePlugins(home) {
  const scope = {
    platform: "claude_code",
    scopeId: hash(`claude-plugins:${home}`),
    outcome: "failed",
    errorCode: "INVALID_CONFIG",
    integrations: [],
  };
  try {
    const canonical = await realpath(home);
    scope.scopeId = hash(`claude-plugins:${canonical}`);
    const installed = await readOptionalJson(join(canonical, "plugins", "installed_plugins.json"));
    const settings = await readOptionalJson(join(canonical, "settings.json"));
    const cacheRoot = await realpath(join(canonical, "plugins", "cache")).catch(() => null);
    for (const plugin of listClaudePlugins(installed, settings))
      scope.integrations.push(...(await describePlugin(cacheRoot, plugin, CLAUDE_LAYOUT)));
    scope.outcome = "success";
    scope.errorCode = null;
  } catch {
    /* Never return exception text, config content or local paths. */
  }
  return scope;
}
