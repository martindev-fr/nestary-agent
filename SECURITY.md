# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue.

Include the agent version, the operating system and the steps to reproduce. You will get an acknowledgement within 5 working days.

## Supported versions

Only the latest minor release of the current major version receives security fixes.

## Security model

- The agent reads only the locations passed explicitly on the command line; it never walks the home directory.
- It never runs commands declared by a configured MCP server. The only process it starts is `codex` with fixed arguments (`--version`, `mcp list --help`, `mcp list --json`).
- Reports are rebuilt from an allowlist before they are printed or sent: server URLs are reduced to their origin, and headers, environment variables, arguments, tokens and local paths are never included.
- The device credential is read from standard input, never from arguments, and stored in a file restricted to its owner (`0600`). It is renewed before it expires.
- The package has no runtime dependency and no install script; CI fails if either appears.
