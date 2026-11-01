# @access/agent (private POC)

Dependency-free Node 22+ discovery agent: one-shot scans, or `login` once then `run` on a schedule (credential renewed automatically, stored in a private 0600 file). Run `node packages/agent/src/cli.mjs --help` from the repository root. It reads only explicitly selected scopes, never runs configured MCP commands, and outputs an allowlisted JSON report. No installation or root privilege is needed.

See [the POC guide](../../docs/ai-inventory.md) for enrolment, synchronisation, tests, security semantics and platform limitations. This package is not published to npm.
