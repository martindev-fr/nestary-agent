import { AgentError } from "./errors.mjs";
import { TOKEN_PATTERN, postAgent } from "./transport.mjs";

// The server keeps a credential valid for 7 days; renewing 3 days early tolerates missed runs.
export const RENEW_BEFORE_MS = 3 * 86_400_000;

export function needsRotation(config, now = Date.now()) {
  const expiresAt = Date.parse(config.expiresAt ?? "");
  return Number.isNaN(expiresAt) || expiresAt - now <= RENEW_BEFORE_MS;
}

/** Exchanges the stored credential for a new one; the caller must persist it before any other call. */
export async function rotateCredential(config, fetchImpl = fetch) {
  const response = await postAgent(
    config.endpoint,
    "agent/token",
    config.token,
    {},
    fetchImpl,
  );
  let body;
  try {
    body = await response.json();
  } catch {
    throw new AgentError("Invalid credential response");
  }
  if (
    body?.deviceId !== config.deviceId ||
    !TOKEN_PATTERN.test(body?.token ?? "") ||
    Number.isNaN(Date.parse(body?.expiresAt ?? ""))
  )
    throw new AgentError("Invalid credential response");
  return { ...config, token: body.token, expiresAt: body.expiresAt };
}
