# Bounded Per-MCP Sandbox Logging

Each sandboxed local MCP server records its own bounded audit log so you can verify `srt` is active and inspect allowed vs. blocked actions.

## How It Works Without Hurting OpenCode Performance

- **Zero background polling in OpenCode**: OpenCode's plugin process never watches or tails log files. Logs are only read on demand when you expand **Logs** or click **Refresh** in Desktop/TUI.
- **Direct `stdio` pass-through**: `mcp-log-wrapper.js` spawns the sandboxed MCP with `stdio: ["inherit", "inherit", "pipe"]`, so MCP JSON-RPC traffic on `stdin` and `stdout` is never buffered or inspected.
- **Selective `stderr` capture**: `SRT_DEBUG=true` is enabled inside the wrapped child process. Only `[SandboxDebug]` lines and OS sandbox/permission denials (`EPERM`, `EROFS`, `Operation not permitted`, `Read-only file system`, or sandbox-context `EACCES` / `Permission denied`) are recorded; unrelated MCP `stderr` chatter is ignored.
- **Non-blocking async writer with backpressure**: `createBoundedLogWriter` tracks byte count in memory and queues asynchronous `appendFile` writes, dropping excess entries if more than **256 writes** (`MAX_PENDING_WRITES`) are queued during a `stderr` flood.

## Storage Limits & Rotation

- Logs are stored as JSONL in `~/.config/opencode/mcp-sandbox/logs/<server>-<hash>.jsonl`.
- Each active log rotates at **256 KB** (`DEFAULT_MAX_LOG_BYTES`) to a single `.jsonl.1` backup, capping disk usage at **512 KB max per MCP server**.

## Log Hygiene & Privacy

- **Secret-free startup headers**: Startup entries record `--name <serverName>` (or the executable basename) rather than raw CLI arguments, so tokens or API keys passed to an MCP server never appear in logs.
- **Sanitized output**: `sanitizeLogMessage` strips ANSI escape sequences, replaces control characters with spaces, and truncates messages at **1,024 characters** (`MAX_LOG_MESSAGE_CHARS`).
- **Symlink refusal**: Both `createBoundedLogWriter` and `readServerLogs` check `lstat` and refuse to write to or read from symbolic links.
