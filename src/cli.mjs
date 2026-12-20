#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import { safeReport } from "./discovery.mjs";
import { AgentError } from "./errors.mjs";
import { DEVICE_ID_PATTERN, login, run } from "./commands.mjs";
import { SCOPE_OPTIONS, collectScopes, pickScopes } from "./scopes.mjs";
import { parseEndpoint, postAgent } from "./transport.mjs";

const SCOPE_USAGE =
  "[--codex-home DIR] [--codex-plugins DIR] [--claude-user FILE] [--claude-plugins DIR] [--claude-project FILE] [--claude-managed FILE] [--claude-local FILE --project-root DIR] [--plugin-manifest FILE]";
// Read from the shipped package.json so the reported version always matches the npm release.
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `nestra-agent --version
nestra-agent --device-id UUID ${SCOPE_USAGE} [--output FILE] [--sync URL] [--report FILE]
nestra-agent login --device-id UUID --sync URL ${SCOPE_USAGE} [--config FILE]
nestra-agent run [--config FILE]

Only explicitly supplied scopes are read.
login reads the one-time credential from stdin, renews it and stores it with the scopes in a private file (0600).
run scans the stored scopes and syncs, renewing the credential before it expires; schedule it with a user timer.
Without a subcommand, NESTRA_AGENT_TOKEN is required for --sync; --report retries an existing sanitised report.`;

async function buildReport(values) {
  if (values.report) {
    if ((await stat(values.report)).size > 3 * 1024 * 1024)
      throw new AgentError("Report too large");
    return safeReport(JSON.parse(await readFile(values.report, "utf8")));
  }
  const scopes = await collectScopes(pickScopes(values));
  return { scanId: randomUUID(), deviceId: values["device-id"], scopes };
}

/** One-shot mode kept for manual scans and report retries. */
async function scanOnce(values) {
  if (!DEVICE_ID_PATTERN.test(values["device-id"] ?? ""))
    throw new AgentError("Device ID required");
  let report = await buildReport(values);
  if (report.deviceId !== values["device-id"])
    throw new AgentError("Report device mismatch");
  report = safeReport(report);
  const json = JSON.stringify(report, null, 2);
  if (values.output)
    await writeFile(values.output, json + "\n", { mode: 0o600, flag: "wx" });
  console.log(json);
  if (!values.sync) return;
  const origin = parseEndpoint(values.sync);
  await postAgent(origin, "sync", process.env.NESTRA_AGENT_TOKEN, report);
  console.error("Inventory synchronised.");
}

export async function main(argv = process.argv.slice(2)) {
  const command = ["login", "run"].includes(argv[0]) ? argv[0] : null;
  const { values } = parseArgs({
    args: command ? argv.slice(1) : argv,
    options: {
      ...SCOPE_OPTIONS,
      "device-id": { type: "string" },
      config: { type: "string" },
      output: { type: "string" },
      sync: { type: "string" },
      report: { type: "string" },
      help: { type: "boolean" },
      version: { type: "boolean" },
    },
  });
  if (values.help) return console.log(HELP);
  if (values.version) return console.log(VERSION);
  if (command === "login") return login(values);
  if (command === "run") return run(values);
  return scanOnce(values);
}

/** npm starts the binary through a symlink, so the entry check compares real paths. */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint())
  main().catch((error) => {
    // Fixed messages only: raw exceptions can contain paths, config content or server diagnostics.
    console.error(
      error instanceof AgentError
        ? `Agent failed: ${error.message}`
        : "Agent failed. Check explicit scopes, device ID and endpoint. No raw diagnostics were emitted.",
    );
    process.exitCode = 1;
  });
