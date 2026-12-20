# @nestary/agent

Local inventory agent for [Nestary](https://github.com/martindev-fr/nestary-agent). It reports which AI assistants (Claude Code, Codex) and MCP servers are configured on a workstation, so your organisation can see them in **Assets → AI integrations**.

- No runtime dependency, no install script, no administrator rights.
- Reads only the locations you pass on the command line.
- Never runs commands declared by an MCP server, and never sends secrets: URLs are reduced to their origin, and headers, environment variables, arguments, tokens and local paths are dropped before anything leaves the machine.

Requires Node.js 22 or later, on Linux or macOS.

## Quick start

1. In Nestary, open **Assets**, section **AI integrations**, and click **Authorise a device**. Copy the device ID and the one-time credential.
2. Log in once. The credential is read from standard input (paste it when prompted), renewed at once and stored in a file only you can read:

   ```sh
   npx -y @nestary/agent@0 login --device-id <DEVICE_ID> --sync <API_URL> \
     --codex-home "$HOME/.codex" \
     --codex-plugins "$HOME/.codex" \
     --claude-user "$HOME/.claude.json" \
     --claude-plugins "$HOME/.claude"
   ```

3. Synchronise. Run it now, then on a schedule (hourly is enough):

   ```sh
   npx -y @nestary/agent@0 run
   ```

   ```sh
   (crontab -l 2>/dev/null; echo "0 * * * * $(command -v npx) -y @nestary/agent@0 run") | crontab -
   ```

A device that does not sync for 7 days must be authorised again.

## Scopes

Pass only the scopes you want inventoried; each one is reported separately, so a failure in one never hides the others.

| Flag | Reads |
|---|---|
| `--codex-home DIR` | MCP servers listed by `codex mcp list --json` (fixed command, isolated temporary directory) |
| `--codex-plugins DIR` | Codex plugins in `DIR/config.toml` and the `.mcp.json` of each cached plugin |
| `--claude-user FILE` | `mcpServers` of `~/.claude.json`, including each project's local servers (project paths are not reported) |
| `--claude-plugins DIR` | Claude Code plugins from `DIR/plugins/installed_plugins.json`, their state from `enabledPlugins` in `DIR/settings.json`, and their bundled MCP servers |
| `--claude-project FILE` | A project `.mcp.json` (repeatable) |
| `--claude-managed FILE` | A managed MCP configuration file |
| `--claude-local FILE --project-root DIR` | The local servers of one project in `.claude.json` |
| `--plugin-manifest FILE` | One `.claude-plugin/plugin.json` (repeatable) |

Account-level claude.ai connectors are not stored on the workstation and are not reported.

## Commands

```text
nestra-agent --version
nestra-agent login --device-id UUID --sync URL <scopes> [--config FILE]
nestra-agent run [--config FILE]
nestra-agent --device-id UUID <scopes> [--output FILE] [--sync URL] [--report FILE]
```

- `login` stores the endpoint, the renewed credential and the scopes in a `0600` file.
- `run` rescans the stored scopes and syncs, renewing the credential before it expires; runs are serialised with a lock.
- Without a subcommand the agent scans once and prints the report, so you can review exactly what would be sent. `--sync` then requires `NESTRA_AGENT_TOKEN`; `--report` resends a saved report.

## Versions

Releases follow [semantic versioning](https://semver.org/) and are listed in [CHANGELOG.md](CHANGELOG.md) and the GitHub releases.

- Pin the major version (`@nestary/agent@0`): you get fixes and new scopes, never a breaking change.
- `nestra-agent --version` prints the installed version.
- Every npm release is built and published by GitHub Actions from a `vX.Y.Z` tag, with [npm provenance](https://docs.npmjs.com/generating-provenance-statements): `npm audit signatures` verifies that the package comes from this repository.

## Development

```sh
npm test
npm run lint
npm run pack:check
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `fix` releases a patch, `feat` a minor version, `!` or `BREAKING CHANGE:` a major one. release-please opens the release pull request; merging it tags the version and publishes it to npm.

## License

[Apache-2.0](LICENSE). Security issues: see [SECURITY.md](SECURITY.md).
