# Configuration & Presets

## File Locations

Configuration and generated runtime files are stored under your OpenCode config directory (respecting `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME`, defaulting to `~/.config/opencode`):

- **Main config:** `~/.config/opencode/mcp-sandbox.json` (JSONC comments `//` and `/* ... */` are supported)
- **Optional per-project config:** `<project>/.opencode/mcp-sandbox.json` — off by default, see [Per-project overrides](#per-project-overrides)
- **Generated `srt` profiles:** `~/.config/opencode/mcp-sandbox/profiles/<project-hash>/<server>-<hash>.json` (one sub-directory per project, so two projects sandboxing the same server name never overwrite each other)
- **Bounded audit logs:** `~/.config/opencode/mcp-sandbox/logs/<server>-<hash>.jsonl`

Your `opencode.json` `mcp` section is **never modified** during normal sandboxing or blocking; it is only edited if you explicitly run **Uninstall** on a server (preserving JSONC comments and file permissions).

## How Runtime Wrapping & Blocking Work

1. When OpenCode loads or reloads MCP servers, `ctx.mcp.transform` inspects each configured server.
2. Any **blocked** local or remote server (`blocked: true`, `blockAllByDefault: true`, or `blockRemoteByDefault: true` for remote servers) is removed from the in-memory MCP registry (`editor.remove(name)`), and any tool call targeting it is rejected in `tool.execute.before` (including nested `batch` calls).
3. Unblocked **remote MCP servers** (`type: "remote"`) are skipped and never modified.
4. For each enabled, unblocked **local MCP server** (`type: "local"`), the plugin writes a dedicated `srt` settings JSON file and wraps its in-memory `command` via `mcp-log-wrapper.js`:

```text
node .../mcp-log-wrapper.js --log ~/.config/opencode/mcp-sandbox/logs/<server>-<hash>.jsonl --name <server> -- \
  <srt-runner> --settings ~/.config/opencode/mcp-sandbox/profiles/<server>-<hash>.json -- <original command...>
```

5. Toggling sandboxing off or removing the plugin calls `ctx.mcp.reload()`, immediately restoring the original unwrapped command.

## `mcp-sandbox.json` Structure

```jsonc
{
  // Optional: override the srt runner command (defaults to bundled @bramvanoploo/sandbox-runtime)
  // "srtCommand": ["srt"],
  // Optional: show/hide the prompt bubble and header status icon (both default to true)
  // "showBubble": true,
  // "showHeaderButton": true,
  // Optional: load <project>/.opencode/mcp-sandbox.json overrides (default: false)
  // "loadProjectConfig": false,
  // Optional: block remote or all MCP servers by default (both default to false)
  // "blockRemoteByDefault": false,
  // "blockAllByDefault": false,
  "template": {
    "network": {
      "allowedDomains": [],
      "deniedDomains": [],
      "allowLocalBinding": false,
      "allowAllUnixSockets": false,
      "allowUnixSockets": []
    },
    "filesystem": {
      "denyRead": ["~/.ssh", "~/.aws", "~/.gnupg"],
      "allowRead": ["."],
      "allowWrite": ["/tmp"],
      "denyWrite": [".env", ".env.*", "*.pem", "*.key"]
    },
    "allowPty": false,
    "enableWeakerNestedSandbox": false
  },
  "servers": {
    "filesystem": {
      "enabled": true,
      // Optional per-server block override (true = blocked, false = explicitly unblocked)
      // "blocked": false,
      "config": {
        "network": {
          "allowedDomains": [],
          "deniedDomains": [],
          "allowLocalBinding": false,
          "allowAllUnixSockets": false,
          "allowUnixSockets": []
        },
        "filesystem": {
          "denyRead": ["~/.ssh", "~/.aws", "~/.gnupg"],
          "allowRead": ["."],
          "allowWrite": ["/tmp"],
          "denyWrite": [".env", ".env.*", "*.pem", "*.key"]
        },
        "allowPty": false,
        "enableWeakerNestedSandbox": false
      }
    }
  }
}
```

## Per-project overrides

Projects can adjust sandbox rules through `<project>/.opencode/mcp-sandbox.json`. This is **off by default** — opt in by setting `"loadProjectConfig": true` in the global `mcp-sandbox.json` (or via the **Let projects add stricter rules** switch in **Settings → MCP Sandbox → Display & Controls**).

Merge rules:

- **Sandboxing** (`servers.<name>.enabled`): a server sandboxed globally stays sandboxed — a project cannot disable it. A project can enable sandboxing for servers that are not sandboxed globally.
- **Blocking**: a global `blocked: true` always wins. An explicit `blocked: false` in the project file unblocks a server that is only blocked by a default flag (`blockRemoteByDefault` / `blockAllByDefault`).
- **Default flags** (`blockRemoteByDefault`, `blockAllByDefault`): `true` in either file applies.
- **Rules** (`template` and per-server `config`): fields in the project file override the global ones field-by-field.
- **Display** (`showBubble`, `showHeaderButton`): project values apply as-is.

The settings page has **Global** and per-project tabs. Project-scoped changes the merge would ignore (for example, disabling a globally sandboxed server) are rejected with an explanation instead of being silently reverted, and **Uninstall** clears a server's project overrides along with its global entry.

## Built-in Presets

| Preset | Network | Filesystem Read | Filesystem Write |
| --- | --- | --- | --- |
| `strict` (default) | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `workspace` | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `.`, `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `networked-npm` | `registry.npmjs.org`, `*.npmjs.org`, `github.com`, `*.github.com` | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
