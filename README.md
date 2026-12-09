# @bramvanoploo/opencode-mcp-sandbox

One-click [`@bramvanoploo/sandbox-runtime`](https://www.npmjs.com/package/@bramvanoploo/sandbox-runtime) (`srt` fork with macOS, Linux, and Windows support) sandboxing for local MCP servers in [OpenCode](https://opencode.ai/) Desktop and TUI (v2 plugin API).

## Companion Plugins

`@bramvanoploo/opencode-mcp-sandbox`, [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-sandbox)), and [`@bramvanoploo/opencode-leak-guard`](https://github.com/bramvanoploo/opencode-leak-guard) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-leak-guard)) are **companion plugins** designed to be used together:

- **[`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox)** sandboxes OpenCode's built-in file tools (`read`, `write`, `edit`, `patch`, `glob`, `grep`, `list`), `webfetch`, and `shell`/`bash` commands.
- **[`@bramvanoploo/opencode-leak-guard`](https://github.com/bramvanoploo/opencode-leak-guard)** closes websearch, `webfetch` redirect, remote Git reference, push, and outbound LLM secret-leak channels.
- **`@bramvanoploo/opencode-mcp-sandbox`** (this plugin) sandboxes the **local MCP server processes** spawned by OpenCode — closing the gap that `opencode-sandbox` cannot intercept — and lets you **block** or **uninstall** both local and remote (`http`/`sse`) MCP servers.

You can check companion plugin status, install missing companions, and check for or apply plugin updates directly from **Settings → MCP Sandbox** (or via `MCP Sandbox: Check & update security plugins` in the TUI Command Palette).

## Prerequisites

- **Node.js** (tested on Node.js 24 and 26 LTS; used to run the bundled `@bramvanoploo/sandbox-runtime` CLI)
- On **Linux**: `bubblewrap` (`bwrap`), `socat`, and `ripgrep` (`rg`)
- On **macOS**: uses built-in `sandbox-exec`
- On **Windows**: run `npx srt windows-install` once (one UAC prompt) to provision the `srt-sandbox` user account and WFP filters

## Installation

### Via npm (recommended)

```bash
opencode plugin add @bramvanoploo/opencode-mcp-sandbox
```

Or add `"@bramvanoploo/opencode-mcp-sandbox"` to `"plugins"` in `~/.config/opencode/opencode.json` (or a project-level `opencode.json`):

```jsonc
{
  "plugins": [
    "@bramvanoploo/opencode-mcp-sandbox"
  ]
}
```

### From a local checkout

```bash
git clone https://github.com/bramvanoploo/opencode-mcp-sandbox.git
cd opencode-mcp-sandbox
npm install
npm run build
```

Then add `/path/to/opencode-mcp-sandbox` to `"plugins"` in `~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": [
    "/path/to/opencode-mcp-sandbox"
  ]
}
```

## Uninstallation

1. Remove `"@bramvanoploo/opencode-mcp-sandbox"` (or the local path) from `"plugins"` in `opencode.json` (or run `opencode plugin remove @bramvanoploo/opencode-mcp-sandbox`).
2. Optional — remove saved MCP sandbox config, generated `srt` profiles, and logs:
   ```bash
   rm -rf ~/.config/opencode/mcp-sandbox.json ~/.config/opencode/mcp-sandbox
   ```
3. Restart OpenCode (and `opencode service restart` if the background server is running).

## Documentation

- [Configuration & Presets](./documentation/configuration.md) — `mcp-sandbox.json`, JSONC support, built-in presets (`strict`, `workspace`, `networked-npm`), `srtCommand`, and in-memory `ctx.mcp.transform` wrapping.
- [Desktop UI & TUI Commands](./documentation/desktop-and-tui.md) — **Settings → MCP Sandbox** (Global and per-project tabs), the **prompt bubble** for per-server toggling and bulk actions, the **header status icon** for a quick protection count, and TUI Command Palette actions.
- [Bounded Per-MCP Sandbox Logging](./documentation/logging.md) — `mcp-log-wrapper.js` `stdio` pass-through, 256 KB/512 KB bounded rotation, backpressure, sanitization, and symlink guards.
- [Security Model & Hardening](./documentation/security.md) — fail-closed enforcement, mandatory protected `denyWrite` paths, domain/path validation, and private atomic writes.

## Development

```bash
npm install
npm run all
npm run test:coverage
```

## Credits

- [`@bramvanoploo/sandbox-runtime`](https://www.npmjs.com/package/@bramvanoploo/sandbox-runtime), forked from [`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime) by Chris Arderne (`@carderne`) and Anthropic's [`sandbox-runtime`](https://github.com/anthropic-experimental/sandbox-runtime) (`srt`)
- [`@opencode/plugin`](https://www.npmjs.com/package/@opencode/plugin) — OpenCode v2 plugin SDK
- [`solid-js`](https://www.solidjs.com/) — reactive UI for the OpenCode Desktop settings interface
- [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-sandbox)) — companion OS-level sandboxing plugin for OpenCode file tools, `webfetch`, and shell commands
- [`@bramvanoploo/opencode-leak-guard`](https://github.com/bramvanoploo/opencode-leak-guard) ([npm](https://www.npmjs.com/package/@bramvanoploo/opencode-leak-guard)) — companion egress and secret-leak guard plugin
