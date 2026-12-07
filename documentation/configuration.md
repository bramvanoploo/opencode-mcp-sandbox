# Configuration & Presets

## File Locations

Configuration and generated runtime files are stored under your OpenCode config directory (respecting `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME`, defaulting to `~/.config/opencode`):

- **Main config:** `~/.config/opencode/mcp-sandbox.json` (JSONC comments `//` and `/* ... */` are supported)
- **Generated `srt` profiles:** `~/.config/opencode/mcp-sandbox/profiles/<server>-<hash>.json`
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
  // Optional: show/hide the prompt bubble and header toggle button (both default to true)
  // "showBubble": true,
  // "showHeaderButton": true,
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

## Built-in Presets

| Preset | Network | Filesystem Read | Filesystem Write |
| --- | --- | --- | --- |
| `strict` (default) | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `workspace` | All blocked | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `.`, `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
| `networked-npm` | `registry.npmjs.org`, `*.npmjs.org`, `github.com`, `*.github.com` | Allow `.`; deny `~/.ssh`, `~/.aws`, `~/.gnupg` | Allow `/tmp`; deny `.env`, `.env.*`, `*.pem`, `*.key` |
