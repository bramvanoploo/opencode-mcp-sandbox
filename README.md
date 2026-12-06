# @bramvanoploo/opencode-mcp-sandbox

One-click [`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime) (`srt` fork with macOS, Linux, and Windows support) sandboxing for local MCP servers in [OpenCode](https://opencode.ai/) Desktop and TUI (v2 plugin API).

Complements [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) by sandboxing **local MCP server processes** spawned by OpenCode, while automatically skipping **remote** MCP servers (`http`/`sse`).

## Features

- **One-click sandboxing**: Sandbox or unsandbox all local MCP servers at once, or toggle individual local MCP servers with a single switch.
- **Local vs. Remote awareness**: Automatically distinguishes `local` from `remote` MCP servers — remote servers are shown in a separate collapsed section and never modified.
- **Pre-configurable default template**: Configure your own default `srt` template (or load built-in `strict`, `workspace`, or `networked-npm` presets) and apply it to one or all local MCP servers.
- **Per-MCP customization**: Override network and filesystem rules (`allowedDomains`, `deniedDomains`, `allowRead`, `denyRead`, `allowWrite`, `denyWrite`, `allowLocalBinding`, `allowAllUnixSockets`, `allowPty`, `enableWeakerNestedSandbox`) independently for each local MCP server, with live `Default template` / `Modified` status indicators.
- **Bounded per-MCP sandbox logs**: View allowed, blocked, and sandbox startup events per local MCP server stored in `~/.config/opencode/mcp-sandbox/logs/` (capped at 256 KB active + 256 KB rotated = 512 KB max per server, read on demand with zero background polling, ANSI/control-character sanitized, and secret CLI arguments omitted).
- **Fail-closed & self-protecting security**: Mandatory `denyWrite` protection for `opencode.json*`, `sandbox.json`, `mcp-sandbox.json`, generated `srt` profiles, audit logs, and plugin `dist/`; fail-closed enforcement when `srt` is unavailable or `mcp-sandbox.json` is malformed; atomic `0o600` file writes inside `0o700` directories; and symlink refusal on log reads and writes.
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
2. Optional — remove saved MCP sandbox config, generated `srt` profiles, and logs:
   ```bash
   rm -rf ~/.config/opencode/mcp-sandbox.json ~/.config/opencode/mcp-sandbox
   ```
3. Restart OpenCode (and `opencode service restart` if the background server is running).

## How It Works

1. Your `opencode.json` `mcp` section stays untouched on disk.
2. Sandbox state, your default template, and per-server rules are stored in `~/.config/opencode/mcp-sandbox.json` (respecting `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME`).
3. For each enabled `local` MCP server, the plugin writes a dedicated `srt` settings JSON file in `~/.config/opencode/mcp-sandbox/profiles/` and writes bounded JSONL audit logs in `~/.config/opencode/mcp-sandbox/logs/`.
4. Using OpenCode's `ctx.mcp.transform` hook, each enabled `local` server's in-memory `command` is wrapped via `mcp-log-wrapper.js` (passing `stdin`/`stdout` straight through with `inherit` and asynchronously recording sandbox-relevant `stderr` lines) around `srt`:
   ```text
   node .../mcp-log-wrapper.js --log ~/.config/opencode/mcp-sandbox/logs/<server>.jsonl --name <server> -- \
     <srt-runner> --settings ~/.config/opencode/mcp-sandbox/profiles/<server>.json -- <original command...>
   ```
   Toggling a server off or reloading calls `ctx.mcp.reload()`, immediately restoring the original unwrapped command.

## Security Hardening

- **Fail-closed enforcement**: If `srt` is unavailable for an enabled local MCP server, or if `mcp-sandbox.json` fails to parse on startup, affected local servers are marked `disabled` so they never run unsandboxed. If `mcp-sandbox.json` becomes corrupted mid-session, the last known-good configuration remains enforced and mutating RPCs refuse to overwrite the file.
- **Mandatory protected `denyWrite` paths**: Every generated `srt` profile automatically denies writes to `mcp-sandbox.json`, `profiles/`, `logs/`, `opencode.json`, `opencode.jsonc`, `sandbox.json` (global and `.opencode/`), and the plugin's `dist/` directory.
- **Input & config validation**: Rejects `"*"` blanket domain wildcards, URL schemes/paths in domain patterns, control characters in domains/paths/`srtCommand`, and prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- **Private atomic writes & symlink guards**: Config and profile files are written atomically with `0o600` permissions inside `0o700` directories; log readers and writers refuse symbolic link targets and bound queued writes (`256` max pending) against `stderr` floods.
- **Secret-free startup logs**: Log headers record the server `--name` rather than raw CLI arguments, preventing tokens or API keys passed on MCP commands from leaking into log files.

## Usage

### OpenCode Desktop

Open **Settings → MCP Sandbox**:
- **Overview & Quick Actions**: One-click **Sandbox all local**, **Unsandbox all**, and **Apply template to all** buttons, an **Open mcp-sandbox.json** button (auto-creates the file if missing), and a **Configuration error** banner whenever `mcp-sandbox.json` fails to parse.
- **Default Template**: Collapsed by default behind **Configure / Collapse**; load a preset (`strict`, `workspace`, `networked-npm`) or edit the template fields and click **Save template**.
- **Local MCP Servers**: Shows each local server's live connection status (`connected`, `failed`, etc.) and whether it uses `Default template` or `Modified`. Each row includes:
  - **Logs**: Collapsible per-server log viewer with **All / Allowed / Blocked** filters, **Refresh**, and **Clear**.
  - **Configure / Collapse**: Inline editor with **Load default template**, **Preview srt JSON**, and **Save & reload MCP**.
  - **Apply template**: Resets that server back to the default template.
  - **Switch**: Enables or disables `srt` sandboxing for that server.
- **Remote MCP Servers**: Separate section below local servers, collapsed by default behind **Show / Hide**, listing remote HTTP/SSE servers as non-sandboxable.

### OpenCode TUI

Open the Command Palette (`Ctrl+P` or `/`) and search for **MCP Sandbox**:
- `MCP Sandbox: Manage servers` — interactive menu to bulk-enable/disable, edit the template, or manage/customize individual local servers (including **View sandbox logs (allowed / blocked)** and **Clear sandbox logs**)
- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`
- `MCP Sandbox: Edit default template`
- `MCP Sandbox: Show status` — displays runtime info, server sandbox states, and any `Config error`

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
npm run test:coverage
```

## Credits

- [`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime) by Chris Arderne (`@carderne`), forked from Anthropic's [`sandbox-runtime`](https://github.com/anthropic-experimental/sandbox-runtime) (`srt`)
- [`@opencode/plugin`](https://www.npmjs.com/package/@opencode/plugin) — OpenCode v2 plugin SDK
- [`solid-js`](https://www.solidjs.com/) — reactive UI for the OpenCode Desktop settings interface
- [`@bramvanoploo/opencode-sandbox`](https://github.com/bramvanoploo/opencode-sandbox) — companion OS-level sandboxing plugin for OpenCode file tools and shell commands
