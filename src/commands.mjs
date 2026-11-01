import { randomUUID } from "node:crypto";
import { safeReport } from "./discovery.mjs";
import { AgentError } from "./errors.mjs";
import { needsRotation, rotateCredential } from "./credential.mjs";
import { collectScopes, parseStoredScopes, pickScopes } from "./scopes.mjs";
import { readSecret } from "./secret-input.mjs";
import {
  defaultConfigPath,
  loadConfig,
  saveConfig,
  withLock,
} from "./store.mjs";
import { TOKEN_PATTERN, parseEndpoint, postAgent } from "./transport.mjs";

export const DEVICE_ID_PATTERN = /^[a-f0-9-]{36}$/i;
const CONFIG_VERSION = 1;

/** Revalidates the stored file: it is local input and may have been edited by hand. */
export function parseConfig(raw) {
  if (
    raw?.version !== CONFIG_VERSION ||
    !DEVICE_ID_PATTERN.test(raw.deviceId ?? "") ||
    !TOKEN_PATTERN.test(raw.token ?? "")
  )
    throw new AgentError("Invalid agent configuration");
  return {
    version: CONFIG_VERSION,
    endpoint: parseEndpoint(raw.endpoint),
    deviceId: raw.deviceId,
    token: raw.token,
    expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : null,
    scopes: parseStoredScopes(raw.scopes),
  };
}

export async function login(values, deps = {}) {
  const configPath = values.config ?? defaultConfigPath();
  if (!DEVICE_ID_PATTERN.test(values["device-id"] ?? ""))
    throw new AgentError("Device ID required");
  const draft = {
    version: CONFIG_VERSION,
    endpoint: parseEndpoint(values.sync ?? ""),
    deviceId: values["device-id"],
    token: await (deps.readSecret ?? readSecret)(),
    expiresAt: null,
    scopes: pickScopes(values),
  };
  if (!TOKEN_PATTERN.test(draft.token))
    throw new AgentError("Agent token required");
  await withLock(configPath, async () => {
    // Rotating at once validates the pasted credential and voids any copy left in a clipboard.
    const config = await rotateCredential(draft, deps.fetch);
    await saveConfig(configPath, config);
  });
  (deps.stderr ?? process.stderr).write(
    `Device configured; credential stored in ${configPath}\n`,
  );
}

const count = (value) => (Number.isInteger(value) && value >= 0 ? value : "?");

export async function run(values, deps = {}) {
  const configPath = values.config ?? defaultConfigPath();
  const summary = await withLock(configPath, async () => {
    let config = parseConfig(await loadConfig(configPath));
    if (needsRotation(config)) {
      config = await rotateCredential(config, deps.fetch);
      // Persisted before syncing: if this fails, the previous credential stays valid for a grace period.
      await saveConfig(configPath, config);
    }
    const report = safeReport({
      scanId: randomUUID(),
      deviceId: config.deviceId,
      scopes: await collectScopes(config.scopes),
    });
    const response = await postAgent(
      config.endpoint,
      "sync",
      config.token,
      report,
      deps.fetch,
    );
    return response.json().catch(() => null);
  });
  // Only validated counters are printed; the server body is otherwise never echoed.
  (deps.stderr ?? process.stderr).write(
    `Inventory synchronised: ${count(summary?.observed)} integration(s), ${count(summary?.failedScopes)} failed scope(s).\n`,
  );
}
