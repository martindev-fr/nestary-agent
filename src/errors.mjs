/**
 * Errors whose message is a fixed, non-sensitive string. Only these are printed;
 * any other failure is reported generically to avoid leaking paths or server diagnostics.
 */
export class AgentError extends Error {}
