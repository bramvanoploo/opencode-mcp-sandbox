import { spawn } from "node:child_process";
import { basename } from "node:path";
import { createInterface } from "node:readline";

import {
  classifySandboxLogLine,
  createBoundedLogWriter,
  DEFAULT_MAX_LOG_BYTES,
  type SandboxLogKind,
} from "./logs.js";

function parseWrapperArgs(argv: readonly string[]): {
  logPath: string;
  serverName: string;
  command: string[];
} {
  let logPath = "";
  let serverName = "";
  const sepIdx = argv.indexOf("--");

  if (sepIdx === -1) {
    return { logPath: "", serverName: "", command: [] };
  }

  for (let i = 0; i < sepIdx; i++) {
    const arg = argv[i];
    if (arg === "--log") {
      const next = i + 1 < sepIdx ? (argv[i + 1] ?? "") : "";
      if (!next) {
        process.stderr.write("mcp-log-wrapper: --log requires a file path\n");
      } else {
        logPath = next;
        i++;
      }
    } else if (arg === "--name") {
      const next = i + 1 < sepIdx ? (argv[i + 1] ?? "") : "";
      if (!next) {
        process.stderr.write("mcp-log-wrapper: --name requires a server name\n");
      } else {
        serverName = next;
        i++;
      }
    }
  }

  return {
    logPath,
    serverName,
    command: argv.slice(sepIdx + 1),
  };
}

function main(): void {
  const { logPath, serverName, command } = parseWrapperArgs(process.argv.slice(2));
  if (command.length === 0) {
    process.stderr.write("mcp-log-wrapper: missing command after --\n");
    process.exit(1);
  }

  const [bin, ...args] = command;
  if (!bin) {
    process.exit(1);
  }

  const writer = logPath ? createBoundedLogWriter(logPath, DEFAULT_MAX_LOG_BYTES) : undefined;
  const record = (kind: SandboxLogKind, message: string) => {
    writer?.write({ ts: Date.now(), kind, message });
  };

  // Never log raw CLI arguments in case they contain tokens or API keys.
  record("info", `Sandbox active (srt) for ${serverName || basename(bin)}`);

  const child = spawn(bin, args, {
    stdio: ["inherit", "inherit", "pipe"],
    env: {
      ...process.env,
      SRT_DEBUG: "true",
    },
  });

  if (child.stderr) {
    const rl = createInterface({ input: child.stderr, crlfDelay: Infinity });
    rl.on("line", (line) => {
      process.stderr.write(`${line}\n`);
      const classified = classifySandboxLogLine(line);
      if (classified) {
        record(classified.kind, classified.message);
      }
    });
  }

  const exitWithFlush = (code: number) => {
    if (!writer) {
      process.exit(code);
    }
    void writer.flush().finally(() => {
      process.exit(code);
    });
  };

  child.on("error", (err) => {
    record("blocked", `Failed to launch sandboxed MCP: ${err.message}`);
    process.stderr.write(`mcp-log-wrapper: ${err.message}\n`);
    exitWithFlush(1);
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      record("info", `MCP process exited via signal ${signal}`);
      const graceful = signal === "SIGINT" || signal === "SIGTERM";
      exitWithFlush(graceful ? 0 : 1);
      return;
    }
    record("info", `MCP process exited with code ${code ?? 0}`);
    exitWithFlush(code ?? 0);
  });

  const forwardSignal = (sig: NodeJS.Signals) => {
    child.kill(sig);
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));
}

main();
