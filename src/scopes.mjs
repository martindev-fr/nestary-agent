import { resolve } from "node:path";
import { scanCodex, scanFile } from "./discovery.mjs";
import { scanCodexPlugins } from "./codex-plugins.mjs";
import { scanClaudePlugins } from "./claude-plugins.mjs";
import { AgentError } from "./errors.mjs";

// Every readable location must be named explicitly; nothing is discovered from the home directory.
export const SCOPE_OPTIONS = {
  "codex-home": { type: "string" },
  "codex-plugins": { type: "string" },
  "claude-user": { type: "string" },
  "claude-plugins": { type: "string" },
  "claude-project": { type: "string", multiple: true },
  "claude-managed": { type: "string" },
  "claude-local": { type: "string" },
  "project-root": { type: "string" },
  "plugin-manifest": { type: "string", multiple: true },
};
const SINGLE = ["codex-home", "codex-plugins", "claude-user", "claude-plugins", "claude-managed", "claude-local", "project-root"];
const MULTIPLE = ["claude-project", "plugin-manifest"];

/** Keeps only scope flags, as absolute paths, so scheduled runs do not depend on their cwd. */
export function pickScopes(values) {
  const scopes = {};
  for (const key of SINGLE)
    if (typeof values[key] === "string") scopes[key] = resolve(values[key]);
  for (const key of MULTIPLE)
    if (Array.isArray(values[key]) && values[key].length)
      scopes[key] = values[key].map((file) => resolve(file));
  if (scopes["claude-local"] && !scopes["project-root"])
    throw new AgentError("project-root required for claude-local");
  if (!Object.keys(scopes).some((key) => key !== "project-root"))
    throw new AgentError("Specify at least one authorised scope");
  return scopes;
}

/** Validates scopes read back from the local configuration before any file is opened. */
export function parseStoredScopes(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentError("Invalid stored scopes");
  for (const [key, entry] of Object.entries(value)) {
    const valid = SINGLE.includes(key)
      ? typeof entry === "string"
      : MULTIPLE.includes(key) &&
        Array.isArray(entry) &&
        entry.every((file) => typeof file === "string");
    if (!valid) throw new AgentError("Invalid stored scopes");
  }
  return pickScopes(value);
}

export async function collectScopes(scopes) {
  const results = [];
  if (scopes["codex-home"]) results.push(await scanCodex(scopes["codex-home"]));
  if (scopes["codex-plugins"])
    results.push(await scanCodexPlugins(scopes["codex-plugins"]));
  if (scopes["claude-plugins"])
    results.push(await scanClaudePlugins(scopes["claude-plugins"]));
  for (const key of ["claude-user", "claude-managed"])
    if (scopes[key]) results.push(await scanFile("claude_code", scopes[key]));
  for (const file of scopes["claude-project"] ?? [])
    results.push(await scanFile("claude_code", file));
  if (scopes["claude-local"])
    results.push(
      await scanFile("claude_code", scopes["claude-local"], scopes["project-root"]),
    );
  for (const file of scopes["plugin-manifest"] ?? [])
    results.push(await scanFile("claude_code", file, null, "plugin"));
  return results;
}
