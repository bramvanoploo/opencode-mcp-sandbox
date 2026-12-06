import { appendFile, lstat, mkdir, rename, rm } from "node:fs/promises";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { sanitizeServerFileName } from "./srt.js";

export type SandboxLogKind = "allowed" | "blocked" | "info";
export type SandboxLogFilter = "all" | SandboxLogKind;

export interface SandboxLogEntry {
  ts: number;
  kind: SandboxLogKind;
  message: string;
}

export interface ServerLogsResult {
  logPath: string;
  sizeBytes: number;
  allowedCount: number;
  blockedCount: number;
  entries: SandboxLogEntry[];
}

export const DEFAULT_MAX_LOG_BYTES = 256 * 1024; // 256 KB active + 256 KB rotated = 512 KB max per MCP server
export const MAX_LOG_MESSAGE_CHARS = 1024;
export const MAX_PENDING_WRITES = 256;

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;

export function sanitizeLogMessage(raw: string): string {
  const cleaned = raw.replace(ANSI_ESCAPE_RE, "").replace(CONTROL_CHARS_RE, " ").trim();
  if (cleaned.length <= MAX_LOG_MESSAGE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_LOG_MESSAGE_CHARS - 3)}...`;
}

export function getServerLogPath(logsDir: string, serverName: string): string {
  return join(logsDir, sanitizeServerFileName(serverName, ".jsonl"));
}

const SANDBOX_BLOCKED_PATTERNS = [
  /Connection blocked to\b/i,
  /HTTP request blocked to\b/i,
  /Rejecting malformed SOCKS host/i,
  /SOCKS auth rejected/i,
  /Sandbox violation/i,
  /Operation not permitted/i,
  /Read-only file system/i,
  /\bEPERM\b/,
  /\bEROFS\b/,
];

const SANDBOX_TOOL_CONTEXT = /\b(?:bwrap|sandbox-exec|srt|SandboxDebug|Sandbox)\b/i;

const ALLOWED_PATTERNS = [
  /Connection allowed to\b/i,
  /Routing (?:CONNECT|HTTP)\b/i,
];

export function classifySandboxLogLine(
  rawLine: string,
): { kind: SandboxLogKind; message: string } | undefined {
  const trimmed = rawLine.trim();
  if (!trimmed) return undefined;

  const isDebug = trimmed.startsWith("[SandboxDebug]");
  const rawMessage = isDebug ? trimmed.slice("[SandboxDebug]".length) : trimmed;
  const message = sanitizeLogMessage(rawMessage);
  if (!message) return undefined;

  if (SANDBOX_BLOCKED_PATTERNS.some((re) => re.test(message))) {
    return { kind: "blocked", message };
  }

  if (
    (isDebug || SANDBOX_TOOL_CONTEXT.test(rawLine)) &&
    (/Permission denied/i.test(message) || /\bEACCES\b/.test(message))
  ) {
    return { kind: "blocked", message };
  }

  if (ALLOWED_PATTERNS.some((re) => re.test(message))) {
    return { kind: "allowed", message };
  }

  if (isDebug) {
    return { kind: "info", message };
  }

  return undefined;
}

export function formatSandboxLogEntry(entry: SandboxLogEntry): string {
  const time = new Date(entry.ts).toLocaleTimeString();
  const tag =
    entry.kind === "blocked" ? "[BLOCKED]" : entry.kind === "allowed" ? "[ALLOWED]" : "[INFO]";
  return `${time} ${tag} ${sanitizeLogMessage(entry.message)}`;
}

export interface AsyncBoundedLogWriter {
  write(entry: SandboxLogEntry): void;
  flush(): Promise<void>;
}

async function isSymlinkAsync(targetPath: string): Promise<boolean> {
  try {
    return (await lstat(targetPath)).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Non-blocking async JSONL log writer that tracks byte size in memory, enforces
 * backpressure against stderr floods, and guards against symlink targets.
 */
export function createBoundedLogWriter(
  logPath: string,
  maxBytes: number = DEFAULT_MAX_LOG_BYTES,
  maxPendingWrites: number = MAX_PENDING_WRITES,
): AsyncBoundedLogWriter {
  let currentBytes = 0;
  let initialized = false;
  let pendingWrites = 0;
  let chain: Promise<void> = Promise.resolve();

  const enqueue = (entry: SandboxLogEntry) => {
    if (pendingWrites >= maxPendingWrites) {
      return;
    }

    const sanitizedEntry: SandboxLogEntry = {
      ts: entry.ts,
      kind: entry.kind,
      message: sanitizeLogMessage(entry.message),
    };
    const line = `${JSON.stringify(sanitizedEntry)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    pendingWrites++;

    chain = chain
      .then(async () => {
        if (!initialized) {
          await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
          try {
            const info = await lstat(logPath);
            if (info.isSymbolicLink()) return;
            currentBytes = info.size;
          } catch {
            currentBytes = 0;
          }
          initialized = true;
        }

        const rotatedPath = `${logPath}.1`;
        if ((await isSymlinkAsync(logPath)) || (await isSymlinkAsync(rotatedPath))) {
          return;
        }

        if (currentBytes + lineBytes > maxBytes) {
          try {
            await rm(rotatedPath, { force: true });
            await rename(logPath, rotatedPath);
          } catch {
            // Ignore rotation errors when file does not exist yet.
          }
          currentBytes = 0;
        }

        await appendFile(logPath, line, { encoding: "utf8", mode: 0o600 });
        currentBytes += lineBytes;
      })
      .catch(() => {
        // Never crash MCP execution if logging fails.
      })
      .finally(() => {
        pendingWrites = Math.max(0, pendingWrites - 1);
      });
  };

  return {
    write: enqueue,
    flush: () => chain,
  };
}

function getSafeRegularFileSize(filePath: string): number {
  try {
    const info = lstatSync(filePath);
    if (info.isSymbolicLink() || !info.isFile()) return 0;
    return info.size;
  } catch {
    return 0;
  }
}

function parseJsonlFile(filePath: string): SandboxLogEntry[] {
  if (!existsSync(filePath)) return [];
  try {
    const info = lstatSync(filePath);
    if (info.isSymbolicLink() || !info.isFile()) return [];
    const content = readFileSync(filePath, "utf8");
    const entries: SandboxLogEntry[] = [];
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Partial<SandboxLogEntry>;
        if (
          typeof parsed.ts === "number" &&
          (parsed.kind === "allowed" || parsed.kind === "blocked" || parsed.kind === "info") &&
          typeof parsed.message === "string"
        ) {
          entries.push({
            ts: parsed.ts,
            kind: parsed.kind,
            message: sanitizeLogMessage(parsed.message),
          });
        }
      } catch {
        // Skip malformed lines.
      }
    }
    return entries;
  } catch {
    return [];
  }
}

export function readServerLogs(
  logsDir: string,
  serverName: string,
  options: { filter?: SandboxLogFilter; limit?: number } = {},
): ServerLogsResult {
  const logPath = getServerLogPath(logsDir, serverName);
  const rotatedPath = `${logPath}.1`;
  const filter = options.filter ?? "all";
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));

  const rotatedEntries = parseJsonlFile(rotatedPath);
  const currentEntries = parseJsonlFile(logPath);
  const allEntries = [...rotatedEntries, ...currentEntries];

  let allowedCount = 0;
  let blockedCount = 0;
  for (const entry of allEntries) {
    if (entry.kind === "allowed") allowedCount++;
    else if (entry.kind === "blocked") blockedCount++;
  }

  const filtered =
    filter === "all" ? allEntries : allEntries.filter((entry) => entry.kind === filter);
  const entries = filtered.slice(-limit).reverse(); // newest first

  const sizeBytes = getSafeRegularFileSize(logPath) + getSafeRegularFileSize(rotatedPath);

  return {
    logPath,
    sizeBytes,
    allowedCount,
    blockedCount,
    entries,
  };
}

export function clearServerLogs(logsDir: string, serverName: string): void {
  const logPath = getServerLogPath(logsDir, serverName);
  const rotatedPath = `${logPath}.1`;
  rmSync(logPath, { force: true });
  rmSync(rotatedPath, { force: true });
}
