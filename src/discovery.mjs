import { createHash } from "node:crypto";
import { readFile, mkdtemp, rm, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export const hash = (value) => createHash("sha256").update(value).digest("hex");
const object = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
export function safeName(value) {
  return typeof value === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._@/-]{0,127}$/.test(value)
    ? value
    : `integration-${hash(String(value)).slice(0, 12)}`;
}
export function origin(value) {
  try {
    if (typeof value !== "string" || value.includes("${")) return null;
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      url.origin.length <= 300
      ? url.origin
      : null;
  } catch {
    return null;
  }
}
export function extract(
  name,
  config,
  source,
  clientVersion = null,
  integrationType = "MCP",
) {
  if (!object(config)) throw new Error("INVALID_CONFIG");
  const transport = object(config.transport) ? config.transport : config;
  const type = transport.type;
  return {
    integrationKey: hash(`${integrationType}:${name}`),
    name: safeName(name),
    integrationType,
    source,
    clientVersion,
    status:
      config.enabled === false || config.disabled === true
        ? "disabled"
        : integrationType === "plugin"
          ? "unknown"
          : config.enabled === true
            ? "enabled"
            : "unknown",
    transport:
      integrationType === "plugin"
        ? "unknown"
        : type === "stdio" || (!type && typeof transport.command === "string")
          ? "stdio"
          : ["http", "streamable_http"].includes(type)
            ? "HTTP"
            : type === "sse"
              ? "SSE"
              : "unknown",
    serverUrl: integrationType === "plugin" ? null : origin(transport.url),
  };
}
export function claudeConfig(data, selector = null) {
  if (!object(data)) throw new Error("INVALID_CONFIG");
  const selected = selector === null ? data : data.projects?.[selector];
  if (!object(selected)) throw new Error("INVALID_CONFIG");
  const sources = [selected.mcpServers ?? {}];
  // The user file also holds local-scope servers per project; project paths are never reported.
  if (selector === null && object(data.projects))
    for (const project of Object.values(data.projects))
      if (object(project) && project.mcpServers !== undefined)
        sources.push(project.mcpServers);
  const byKey = new Map();
  for (const servers of sources) {
    if (!object(servers)) throw new Error("INVALID_CONFIG");
    for (const [name, config] of Object.entries(servers)) {
      const item = extract(name, config, "configuration");
      if (!byKey.has(item.integrationKey)) byKey.set(item.integrationKey, item);
    }
  }
  return [...byKey.values()];
}
export async function scanFile(platform, path, selector = null, kind = "mcp") {
  const scope = {
    platform,
    scopeId: hash(`${kind}:${path}:${selector ?? ""}`),
    outcome: "failed",
    errorCode: "INVALID_CONFIG",
    integrations: [],
  };
  try {
    // Resolve only the explicitly supplied file. No recursive traversal or following manifest paths.
    const canonical = await realpath(path);
    scope.scopeId = hash(`${kind}:${canonical}:${selector ?? ""}`);
    if ((await stat(canonical)).size > 2 * 1024 * 1024)
      throw new Error("INVALID_CONFIG");
    const text = await readFile(canonical, "utf8");
    if (Buffer.byteLength(text) > 2 * 1024 * 1024)
      throw new Error("INVALID_CONFIG");
    const data = JSON.parse(text);
    if (kind === "plugin") {
      if (!object(data) || typeof data.name !== "string")
        throw new Error("INVALID_CONFIG");
      scope.integrations = [
        extract(data.name, data, "configuration", null, "plugin"),
      ];
    } else scope.integrations = claudeConfig(data, selector);
    scope.outcome = "success";
    scope.errorCode = null;
  } catch {
    /* Never return exception text, config content or local paths. */
  }
  return scope;
}
export async function scanCodex(home, run = exec) {
  const scope = {
    platform: "codex",
    scopeId: hash(`codex:${home}`),
    outcome: "failed",
    errorCode: "DISCOVERY_FAILED",
    integrations: [],
  };
  let cwd;
  try {
    const canonical = await realpath(home);
    scope.scopeId = hash(`codex:${canonical}`);
    cwd = await mkdtemp(join(tmpdir(), "nestra-scan-"));
    const { NESTRA_AGENT_TOKEN: _agentToken, ...clientEnv } = process.env;
    const options = {
      cwd,
      env: { ...clientEnv, CODEX_HOME: canonical },
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    };
    // Fixed executable/arguments; never run commands declared by a server.
    const versionResult = await run("codex", ["--version"], options);
    const version =
      /^codex-cli (\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)\s*$/.exec(
        versionResult.stdout,
      )?.[1] ?? null;
    const help = await run("codex", ["mcp", "list", "--help"], options);
    if (!help.stdout.includes("--json")) throw new Error("UNSUPPORTED");
    const result = await run("codex", ["mcp", "list", "--json"], options);
    const rows = JSON.parse(result.stdout);
    if (
      !Array.isArray(rows) ||
      rows.some((r) => !object(r) || typeof r.name !== "string")
    )
      throw new Error("INVALID_CONFIG");
    scope.integrations = rows.map((row) =>
      extract(row.name, row, "local_cli", version),
    );
    scope.outcome = "success";
    scope.errorCode = null;
  } catch (error) {
    if (error.code === "ENOENT") {
      scope.outcome = "unavailable";
      scope.errorCode = "TOOL_UNAVAILABLE";
    }
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true });
  }
  return scope;
}

// Reconstruct retries from the same allowlist before printing or transmitting.
export function safeReport(value) {
  const uuid = (v) =>
    typeof v === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      v,
    );
  const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  const choice = (v, choices) => {
    if (!choices.includes(v)) throw new Error("INVALID_REPORT");
    return v;
  };
  if (
    !object(value) ||
    !uuid(value.scanId) ||
    !uuid(value.deviceId) ||
    !Array.isArray(value.scopes) ||
    value.scopes.length > 30
  )
    throw new Error("INVALID_REPORT");
  return {
    scanId: value.scanId,
    deviceId: value.deviceId,
    scopes: value.scopes.map((scope) => {
      if (
        !object(scope) ||
        !digest(scope.scopeId) ||
        !Array.isArray(scope.integrations) ||
        scope.integrations.length > 500
      )
        throw new Error("INVALID_REPORT");
      return {
        platform: choice(scope.platform, ["codex", "claude_code"]),
        scopeId: scope.scopeId,
        outcome: choice(scope.outcome, ["success", "failed", "unavailable"]),
        errorCode: choice(scope.errorCode, [
          null,
          "TOOL_UNAVAILABLE",
          "DISCOVERY_FAILED",
          "INVALID_CONFIG",
        ]),
        integrations: scope.integrations.map((i) => {
          if (
            !object(i) ||
            !digest(i.integrationKey) ||
            safeName(i.name) !== i.name ||
            !(
              i.clientVersion === null ||
              (typeof i.clientVersion === "string" &&
                /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(i.clientVersion))
            ) ||
            !(i.serverUrl === null || origin(i.serverUrl) === i.serverUrl)
          )
            throw new Error("INVALID_REPORT");
          return {
            integrationKey: i.integrationKey,
            name: i.name,
            integrationType: choice(i.integrationType, ["MCP", "plugin"]),
            source: choice(i.source, ["local_cli", "configuration"]),
            clientVersion: i.clientVersion,
            status: choice(i.status, ["enabled", "disabled", "unknown"]),
            transport: choice(i.transport, ["stdio", "HTTP", "SSE", "unknown"]),
            serverUrl: i.serverUrl,
          };
        }),
      };
    }),
  };
}
