# Security Model & Hardening

`@bramvanoploo/opencode-mcp-sandbox` is designed to fail closed and protect its own configuration and OpenCode's configuration from tampering by sandboxed MCP servers.

## Fail-Closed Enforcement

- **Unavailable `srt` runtime**: If an enabled local MCP server is configured to be sandboxed and `srt` cannot be resolved, `ctx.mcp.transform` sets `disabled: true` on that server rather than letting it run unsandboxed, and RPC handlers refuse to enable sandboxing while `srt` is unavailable.
- **Corrupted `mcp-sandbox.json` on startup**: If `mcp-sandbox.json` fails to parse or does not contain a JSON object at startup (with no prior `lastGoodConfig`), all local MCP servers are marked `disabled: true` and `status().configError` is surfaced in Desktop and TUI.
- **Corrupted `mcp-sandbox.json` mid-session**: If `mcp-sandbox.json` becomes corrupted after a valid load, `lastGoodConfig` remains enforced and all mutating RPCs refuse to overwrite the broken file.

## Mandatory Protected `denyWrite` Paths

Every generated `srt` profile automatically appends mandatory write-protected paths (`getMandatoryProtectedWritePaths`) to `filesystem.denyWrite`, preventing a sandboxed MCP server from modifying:

- `~/.config/opencode/mcp-sandbox.json`
- `~/.config/opencode/mcp-sandbox/profiles/` and `~/.config/opencode/mcp-sandbox/logs/`
- `~/.config/opencode/opencode.json`, `opencode.jsonc`, `sandbox.json`, `leak-guard.json`, `leak-guard-audit.jsonl`, and `leak-guard-audit.jsonl.1`
- Project-level `opencode.json`, `opencode.jsonc`, `.opencode/opencode.json`, `.opencode/opencode.jsonc`, `.opencode/sandbox.json`, and `.opencode/leak-guard.json`
- The plugin's own `dist/` directory

## Input Validation & File Permissions

- **Domain validation (`sanitizeDomainPattern`)**: Rejects `"*"` blanket wildcards, URL schemes/paths, and control characters (including before trimming) in `allowedDomains` and `deniedDomains`.
- **Path & command validation**: Strips entries containing control characters (`NUL`, `CR`, `LF`, etc.) from filesystem paths and `srtCommand`.
- **Prototype-pollution protection (`isSafeObjectKey`)**: Rejects `__proto__`, `constructor`, and `prototype` keys and stores parsed server maps in `Object.create(null)`.
- **Executable lookup (`findExecutableInPath`)**: Verifies `statSync(candidate).isFile()` and `X_OK` permissions on POSIX so directories or non-executable files in `PATH` are ignored.
- **Private atomic writes (`writePrivateFileAtomic` / `writeFileAtomic`)**: Writes `mcp-sandbox.json` and generated `srt` profiles via temporary files (`0o600`) inside `0o700` directories before atomic `renameSync`, serialized through `withConfigLock`. When uninstalling a server from `opencode.json` / `opencode.jsonc`, `writeFileAtomic` preserves the existing file's permission mode.

## Server Blocking & Tool-Call Enforcement

- **Registry removal**: Blocked local and remote MCP servers (via per-server `blocked: true`, `blockAllByDefault`, or `blockRemoteByDefault` for remote servers) are removed from OpenCode's in-memory MCP registry during `ctx.mcp.transform`.
- **Tool execution guard (`tool.execute.before`)**: Even if a tool call is dispatched directly or inside a `batch` tool call, `execute.before` rejects calls matching any blocked server (and fails closed for local servers when `mcp-sandbox.json` is corrupted).
