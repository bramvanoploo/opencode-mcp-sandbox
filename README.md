# @bramvanoploo/opencode-mcp-sandbox

One-click [`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime) (`srt` fork with macOS, Linux, and Windows support) sandboxing for local MCP servers in [OpenCode](https://opencode.ai/) Desktop and TUI (v2 plugin API).

Complements [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) by sandboxing **local MCP server processes** spawned by OpenCode, while automatically skipping **remote** MCP servers (`http`/`sse`).

## Features

- **One-click sandboxing**: Sandbox or unsandbox all local MCP servers at once, or toggle individual local MCP servers with a single switch.
- **Local vs. Remote awareness**: Automatically distinguishes `local` from `remote` MCP servers — remote servers are displayed as non-sandboxable and never modified.
- **Pre-configurable default template**: Configure your own default `srt` template (or load built-in `strict`, `workspace`, or `networked-npm` presets) and apply it to one or all local MCP servers.
- **Per-MCP customization**: Override network and filesystem rules (`allowedDomains`, `deniedDomains`, `allowRead`, `denyRead`, `allowWrite`, `denyWrite`, `allowLocalBinding`, `allowAllUnixSockets`, `allowPty`, `enableWeakerNestedSandbox`) independently for each local MCP server.
- **OpenCode Desktop & TUI**:
  - **Desktop**: **Settings → MCP Sandbox** page + Command Palette actions.
  - **TUI**: Command Palette actions using native interactive dialogs (`select`, `prompt`, `alert`, `toast`).
- **Non-destructive**: Your `opencode.json` is never modified — sandboxing is applied in memory at runtime via `ctx.mcp.transform`.
- **Cross-platform (`@carderne/sandbox-runtime`)**: Bundles `@carderne/sandbox-runtime` for macOS (`sandbox-exec`), Linux (`bubblewrap`), and Windows (`srt-sandbox` + WFP), with optional `srtCommand` override in `mcp-sandbox.json`.

## Prerequisites

- **Node.js** (used to run the bundled `@carderne/sandbox-runtime` CLI)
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
2. Optional — remove saved MCP sandbox config and generated `srt` profiles:
   ```bash
   rm -rf ~/.config/opencode/mcp-sandbox.json ~/.config/opencode/mcp-sandbox
   ```
3. Restart OpenCode (and `opencode service restart` if the background server is running).

## How It Works

1. Your `opencode.json` `mcp` section stays untouched on disk.
2. Sandbox state, your default template, and per-server rules are stored in `~/.config/opencode/mcp-sandbox.json` (respecting `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME`).
3. For each enabled `local` MCP server, the plugin writes a dedicated `srt` settings JSON file in `~/.config/opencode/mcp-sandbox/profiles/`.
4. Using OpenCode's `ctx.mcp.transform` hook, each enabled `local` server's in-memory `command` is wrapped before OpenCode spawns it:
   ```text
   <srt-runner> --settings ~/.config/opencode/mcp-sandbox/profiles/<server>.json -- <original command...>
   ```
   Toggling a server off or reloading calls `ctx.mcp.reload()`, immediately restoring the original unwrapped command.

## Usage

### OpenCode Desktop

Open **Settings → MCP Sandbox**:
- **Overview & Quick Actions**: One-click **Sandbox all local**, **Unsandbox all**, and **Apply template to all** buttons.
- **Default Template**: Load a preset (`strict`, `workspace`, `networked-npm`) or edit the template fields and click **Save template**.
- **Configured MCP Servers**: View all `local` and `remote` MCP servers, toggle sandboxing per local server, apply the template to a single server, or click **Customize** to edit that server's individual `srt` rules and preview its generated `srt` JSON.

### OpenCode TUI

Open the Command Palette (`Ctrl+P` or `/`) and search for **MCP Sandbox**:
- `MCP Sandbox: Manage servers` — interactive menu to bulk-enable/disable, edit the template, or manage/customize individual local servers
- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`
- `MCP Sandbox: Edit default template`
- `MCP Sandbox: Show status`

## Built-in Presets

| Preset | Network | Filesystem Read | Filesystem Write |
| --- | --- | --- | --- |
| `strict` (default) | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `workspace` | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `.`, `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `networked-npm` | `registry.npmjs.org`, `*.npmjs.org`, `github.com`, `*.github.com` | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |

## Development

```bash
npm install
npm run all
```

## Credits

- [`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime) by Chris Arderne (`@carderne`), forked from Anthropic's [`sandbox-runtime`](https://github.com/anthropic-experimental/sandbox-runtime) (`srt`)
- [`@opencode/plugin`](https://www.npmjs.com/package/@opencode/plugin) — OpenCode v2 plugin SDK
- [`solid-js`](https://www.solidjs.com/) — reactive UI for the OpenCode Desktop settings interface
- [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) — companion OS-level sandboxing plugin for OpenCode file tools and shell commands
