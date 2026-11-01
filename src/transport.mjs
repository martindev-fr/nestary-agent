import { AgentError } from "./errors.mjs";

export const TOKEN_PATTERN = /^nestra_ai_[a-f0-9]{64}$/;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const API_PREFIX = "/api/v1/integrations/ai-inventory";

/** Returns a validated origin; credentials, paths and plain HTTP to remote hosts are refused. */
export function parseEndpoint(value) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new AgentError("Sync requires HTTPS or loopback HTTP");
  }
  const loopbackHttp =
    endpoint.protocol === "http:" && LOOPBACK_HOSTS.includes(endpoint.hostname);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.protocol !== "https:" && !loopbackHttp)
  )
    throw new AgentError("Sync requires HTTPS or loopback HTTP");
  return endpoint.origin;
}

/** POSTs to a fixed agent route; server bodies are never echoed. */
export async function postAgent(origin, route, token, body, fetchImpl = fetch) {
  if (!TOKEN_PATTERN.test(token ?? ""))
    throw new AgentError("Agent token required");
  const response = await fetchImpl(new URL(`${API_PREFIX}/${route}`, origin), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 401)
    throw new AgentError(
      "Credential rejected (expired, revoked or membership changed); enroll the device again",
    );
  // Intermediaries can include credential-bearing diagnostics in error bodies.
  if (!response.ok) throw new AgentError(`Request rejected (HTTP ${response.status})`);
  return response;
}
