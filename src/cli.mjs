#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { readFile, writeFile, stat } from "node:fs/promises";
import { scanCodex, scanFile, safeReport } from "./discovery.mjs";

export async function main() {
  const { values } = parseArgs({
    options: {
      "codex-home": { type: "string" },
      "claude-user": { type: "string" },
      "claude-project": { type: "string", multiple: true },
      "claude-managed": { type: "string" },
      "claude-local": { type: "string" },
      "project-root": { type: "string" },
      "plugin-manifest": { type: "string", multiple: true },
      "device-id": { type: "string" },
      output: { type: "string" },
      sync: { type: "string" },
      report: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "nestra-agent --device-id UUID [--codex-home DIR] [--claude-user FILE] [--claude-project FILE] [--claude-managed FILE] [--claude-local FILE --project-root DIR] [--plugin-manifest FILE] [--output FILE] [--sync URL] [--report FILE]\nOnly explicitly supplied scopes are read. NESTRA_AGENT_TOKEN is required for sync. --report retries an existing sanitised report.",
    );
    return;
  }
  if (!/^[a-f0-9-]{36}$/i.test(values["device-id"] ?? ""))
    throw new Error("Device ID required");
  let report;
  if (values.report) {
    if ((await stat(values.report)).size > 3 * 1024 * 1024)
      throw new Error("Report too large");
    report = safeReport(JSON.parse(await readFile(values.report, "utf8")));
  } else {
    const scopes = [];
    if (values["codex-home"])
      scopes.push(await scanCodex(resolve(values["codex-home"])));
    for (const flag of ["claude-user", "claude-managed"])
      if (values[flag])
        scopes.push(await scanFile("claude_code", resolve(values[flag])));
    for (const file of values["claude-project"] ?? [])
      scopes.push(await scanFile("claude_code", resolve(file)));
    if (values["claude-local"]) {
      if (!values["project-root"])
        throw new Error("project-root required for claude-local");
      scopes.push(
        await scanFile(
          "claude_code",
          resolve(values["claude-local"]),
          resolve(values["project-root"]),
        ),
      );
    }
    for (const file of values["plugin-manifest"] ?? [])
      scopes.push(await scanFile("claude_code", resolve(file), null, "plugin"));
    if (!scopes.length)
      throw new Error("Specify at least one authorised scope");
    report = { scanId: randomUUID(), deviceId: values["device-id"], scopes };
  }
  if (report.deviceId !== values["device-id"])
    throw new Error("Report device mismatch");
  report = safeReport(report);
  const json = JSON.stringify(report, null, 2);
  if (values.output)
    await writeFile(values.output, json + "\n", { mode: 0o600, flag: "wx" });
  console.log(json);
  if (values.sync) {
    const endpoint = new URL(values.sync);
    if (
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      (endpoint.protocol !== "https:" &&
        !(
          endpoint.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
        ))
    )
      throw new Error("Sync requires HTTPS or loopback HTTP");
    const token = process.env.NESTRA_AGENT_TOKEN;
    if (!/^nestra_ai_[a-f0-9]{64}$/.test(token ?? ""))
      throw new Error("Agent token required");
    endpoint.pathname = "/api/v1/integrations/ai-inventory/sync";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: json,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error("Sync rejected");
    // Do not echo server response bodies; intermediaries can include credential-bearing diagnostics.
    console.error("Inventory synchronised.");
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error(
      "Agent failed. Check explicit scopes, device ID and endpoint. No raw diagnostics were emitted.",
    );
    process.exitCode = 1;
  });
