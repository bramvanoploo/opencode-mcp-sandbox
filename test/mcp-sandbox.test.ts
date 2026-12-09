import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  cloneProfile,
  createDefaultTemplate,
  getConfigPaths,
  getMandatoryProtectedWritePaths,
  getPresetById,
  isSafeObjectKey,
  loadMcpSandboxConfig,
  loadMcpSandboxConfigDetailed,
  loadMergedMcpSandboxConfig,
  normalizeProfile,
  profilesEqual,
  resetMcpSandboxProjectOverrides,
  sanitizeDomainPattern,
  saveMcpSandboxConfig,
  saveMcpSandboxProjectOverrides,
  serverMatchesTarget,
  stripJsonComments,
  toSrtSettingsJson,
  type PresetId,
} from "../src/config.js";
import { getMcpServerOpenCodeScopes } from "../src/opencode-config.js";
import {
  classifySandboxLogLine,
  clearServerLogs,
  createBoundedLogWriter,
  formatSandboxLogEntry,
  getServerLogPath,
  MAX_LOG_MESSAGE_CHARS,
  readServerLogs,
  sanitizeLogMessage,
} from "../src/logs.js";
import { createMcpSandboxPlugin } from "../src/plugin.js";
import {
  formatListInput,
  formatRpcError,
  isRecord,
  parseActionResult,
  parseListInput,
  type McpSandboxStatusPayload,
} from "../src/rpc.js";
import {
  findExecutableInPath,
  isWrappedWithSrt,
  resolveSrtRunner,
  sanitizeServerFileName,
  wrapCommandWithSrt,
  writeServerProfileFile,
} from "../src/srt.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("config helpers", () => {
  it("resolves config paths from OPENCODE_CONFIG_DIR, XDG_CONFIG_HOME, or default", () => {
    const custom = getConfigPaths({ OPENCODE_CONFIG_DIR: "/tmp/custom-oc" });
    assert.equal(custom.configDir, "/tmp/custom-oc");
    assert.equal(custom.configPath, "/tmp/custom-oc/mcp-sandbox.json");
    assert.equal(custom.profilesDir, "/tmp/custom-oc/mcp-sandbox/profiles");

    const xdg = getConfigPaths({ XDG_CONFIG_HOME: "/tmp/xdg-cfg" });
    assert.equal(xdg.configDir, "/tmp/xdg-cfg/opencode");

    const fallback = getConfigPaths({});
    assert.ok(fallback.configPath.endsWith("mcp-sandbox.json"));
  });

  it("strips JSONC comments while preserving strings and escapes", () => {
    const jsonc = `{
      // line comment
      "url": "https://example.com//not-a-comment",
      "quote": "escaped \\" // still in string",
      /* block
         comment */
      "ok": true
    }`;
    const parsed = JSON.parse(stripJsonComments(jsonc));
    assert.equal(parsed.url, "https://example.com//not-a-comment");
    assert.equal(parsed.quote, 'escaped " // still in string');
    assert.equal(parsed.ok, true);
  });

  it("loads defaults for missing, malformed, or non-object config files", () => {
    const dir = makeTempDir("mcp-sandbox-badcfg-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });

    // Missing file
    assert.deepEqual({ ...loadMcpSandboxConfig(paths.configPath).servers }, {});

    // Malformed JSON
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configPath, "{ invalid json", "utf8");
    assert.deepEqual({ ...loadMcpSandboxConfig(paths.configPath).servers }, {});

    // Non-object JSON
    writeFileSync(paths.configPath, "[]", "utf8");
    assert.deepEqual({ ...loadMcpSandboxConfig(paths.configPath).servers }, {});

    // Partial/valid JSONC with invalid server entry and srtCommand
    writeFileSync(
      paths.configPath,
      `{
        // custom srtCommand
        "srtCommand": ["srt", ""],
        "template": {
          "network": { "allowedDomains": [" example.com ", "example.com"], "allowLocalBinding": true },
          "filesystem": { "allowRead": ["."], "denyRead": [], "allowWrite": ["/tmp"], "denyWrite": [] },
          "allowPty": true,
          "enableWeakerNestedSandbox": true
        },
        "servers": {
          "bad": "not-an-object",
          "good": { "enabled": true, "config": { "network": { "allowedDomains": ["a.com"] } } }
        }
      }`,
      "utf8",
    );
    const loaded = loadMcpSandboxConfig(paths.configPath);
    assert.deepEqual(loaded.srtCommand, ["srt"]);
    assert.deepEqual(loaded.template.network.allowedDomains, ["example.com"]);
    assert.equal(loaded.template.allowPty, true);
    assert.equal(loaded.template.enableWeakerNestedSandbox, true);
    assert.equal(loaded.servers.bad, undefined);
    assert.equal(loaded.servers.good?.enabled, true);
    assert.deepEqual(loaded.servers.good?.config.network.allowedDomains, ["a.com"]);
  });

  it("handles presets, normalizeProfile, cloneProfile, and toSrtSettingsJson", () => {
    assert.equal(getPresetById("nonexistent" as PresetId), undefined);
    const strict = getPresetById("strict");
    const workspace = getPresetById("workspace");
    const npmPreset = getPresetById("networked-npm");
    assert.ok(strict && workspace && npmPreset);

    const normalizedFromBad = normalizeProfile("not-an-object", strict);
    assert.deepEqual(normalizedFromBad, strict);

    const cloned = cloneProfile(strict);
    assert.equal(profilesEqual(strict, cloned), true);
    cloned.network.allowUnixSockets = ["/tmp/sock.sock"];
    assert.equal(profilesEqual(strict, cloned), false);
    cloned.network.allowAllUnixSockets = true;
    cloned.allowPty = true;
    cloned.enableWeakerNestedSandbox = true;

    const json = toSrtSettingsJson(cloned, ["/extra/read", "."]);
    assert.equal(json.network.allowAllUnixSockets, true);
    assert.deepEqual(json.network.allowUnixSockets, ["/tmp/sock.sock"]);
    assert.equal(json.allowPty, true);
    assert.equal(json.enableWeakerNestedSandbox, true);
    assert.ok(json.filesystem.allowRead.includes("/extra/read"));
    assert.equal(json.filesystem.allowRead.filter((p) => p === ".").length, 1);

    // Save and reload roundtrip
    const dir = makeTempDir("mcp-sandbox-roundtrip-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });
    saveMcpSandboxConfig(paths.configPath, { template: npmPreset, servers: {} });
    assert.deepEqual(
      loadMcpSandboxConfig(paths.configPath).template.network.allowedDomains,
      npmPreset.network.allowedDomains,
    );
  });
});

describe("srt helpers", () => {
  it("resolves custom, bundled (with and without node on PATH), and PATH srt runners", () => {
    const custom = resolveSrtRunner(["/custom/srt", "--flag"]);
    assert.equal(custom.available, true);
    assert.equal(custom.source, "custom");
    assert.deepEqual(custom.command, ["/custom/srt", "--flag"]);

    // Bundled with node on PATH
    const binDir = makeTempDir("mcp-sandbox-bin-");
    const nodeBin = join(binDir, "node");
    writeFileSync(nodeBin, "#!/bin/sh\n", "utf8");
    chmodSync(nodeBin, 0o755);
    const bundledWithNode = resolveSrtRunner(undefined, { PATH: binDir });
    assert.equal(bundledWithNode.available, true);
    assert.equal(bundledWithNode.source, "bundled");
    assert.equal(bundledWithNode.command[0], nodeBin);
    assert.ok(bundledWithNode.command[1]!.endsWith("cli.js"));

    // Bundled without node on PATH falls back to "node"
    const bundledNoPath = resolveSrtRunner(undefined, { PATH: "" });
    assert.equal(bundledNoPath.available, true);
    assert.equal(bundledNoPath.source, "bundled");
    assert.equal(bundledNoPath.command[0], "node");
  });

  it("sanitizes server filenames without collisions and writes profile files", () => {
    const a = sanitizeServerFileName("foo/bar");
    const b = sanitizeServerFileName("foo_bar");
    assert.notEqual(a, b);
    assert.ok(sanitizeServerFileName("///").startsWith("mcp-"));

    const profilesDir = makeTempDir("mcp-sandbox-profiles-");
    const profile = createDefaultTemplate();
    const fileWithDeny = writeServerProfileFile(profilesDir, "My Server", profile);
    assert.ok(existsSync(fileWithDeny));
    const parsed = JSON.parse(readFileSync(fileWithDeny, "utf8"));
    assert.ok(Array.isArray(parsed.filesystem.allowRead));

    profile.filesystem.denyRead = [];
    const fileNoDeny = writeServerProfileFile(profilesDir, "NoDeny", profile);
    assert.ok(existsSync(fileNoDeny));
  });

  it("wraps commands safely and ignores empty commands or runners", () => {
    const profilePath = "/tmp/profiles/fs.json";
    assert.deepEqual(wrapCommandWithSrt([], ["srt"], profilePath), []);
    assert.deepEqual(wrapCommandWithSrt(["npx"], [], profilePath), ["npx"]);

    const original = ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"];
    const wrapped = wrapCommandWithSrt(original, ["srt"], profilePath);
    assert.equal(isWrappedWithSrt(wrapped, profilePath), true);
    assert.equal(isWrappedWithSrt(original, profilePath), false);
    assert.deepEqual(wrapCommandWithSrt(wrapped, ["srt"], profilePath), wrapped);

    const wrappedWithLog = wrapCommandWithSrt(original, ["srt"], profilePath, {
      logPath: "/tmp/logs/fs.jsonl",
      nodeBin: "/usr/bin/node",
      wrapperPath: "/tmp/dist/mcp-log-wrapper.js",
    });
    assert.equal(wrappedWithLog[0], "/usr/bin/node");
    assert.equal(wrappedWithLog[1], "/tmp/dist/mcp-log-wrapper.js");
    assert.equal(wrappedWithLog[2], "--log");
    assert.equal(wrappedWithLog[3], "/tmp/logs/fs.jsonl");
    assert.equal(isWrappedWithSrt(wrappedWithLog, profilePath), true);
  });
});

describe("bounded sandbox logs", () => {
  it("classifies allowed, blocked, and info lines accurately and formats entries", () => {
    assert.deepEqual(classifySandboxLogLine("[SandboxDebug] Connection allowed to github.com:443"), {
      kind: "allowed",
      message: "Connection allowed to github.com:443",
    });
    assert.deepEqual(classifySandboxLogLine("[SandboxDebug] Connection blocked to evil.com:443"), {
      kind: "blocked",
      message: "Connection blocked to evil.com:443",
    });
    assert.deepEqual(classifySandboxLogLine("Error: EPERM: operation not permitted, open '/etc/shadow'"), {
      kind: "blocked",
      message: "Error: EPERM: operation not permitted, open '/etc/shadow'",
    });
    assert.deepEqual(classifySandboxLogLine("[SandboxDebug] EACCES: Permission denied"), {
      kind: "blocked",
      message: "EACCES: Permission denied",
    });
    // Generic non-sandbox Permission denied without sandbox context is not misclassified
    assert.equal(classifySandboxLogLine("API returned 403 Permission denied"), undefined);
    assert.deepEqual(classifySandboxLogLine("[SandboxDebug] Initializing sandbox..."), {
      kind: "info",
      message: "Initializing sandbox...",
    });
    assert.equal(classifySandboxLogLine("[SandboxDebug]   "), undefined);
    assert.equal(classifySandboxLogLine("normal stdout-like stderr chatter"), undefined);
    assert.equal(classifySandboxLogLine("   "), undefined);

    const formattedBlocked = formatSandboxLogEntry({ ts: 0, kind: "blocked", message: "bad" });
    const formattedAllowed = formatSandboxLogEntry({ ts: 0, kind: "allowed", message: "ok" });
    const formattedInfo = formatSandboxLogEntry({ ts: 0, kind: "info", message: "init" });
    assert.ok(formattedBlocked.includes("[BLOCKED] bad"));
    assert.ok(formattedAllowed.includes("[ALLOWED] ok"));
    assert.ok(formattedInfo.includes("[INFO] init"));
  });

  it("writes and rotates asynchronously with createBoundedLogWriter and handles mcp-log-wrapper subprocess", async () => {
    const logsDir = makeTempDir("mcp-sandbox-wrapper-");
    const logPath = getServerLogPath(logsDir, "wrapped-server");
    mkdirSync(logsDir, { recursive: true });

    const writer = createBoundedLogWriter(logPath, 180);
    for (let i = 0; i < 6; i++) {
      writer.write({ ts: 100 + i, kind: "allowed", message: `async-${i}-${"y".repeat(30)}` });
    }
    await writer.flush();
    assert.equal(existsSync(logPath), true);
    assert.equal(existsSync(`${logPath}.1`), true);
    clearServerLogs(logsDir, "wrapped-server");

    writeFileSync(logPath, "not-valid-json\n{\"ts\":1,\"kind\":\"info\",\"message\":\"ok\"}\n", "utf8");
    const parsed = readServerLogs(logsDir, "wrapped-server");
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.message, "ok");

    const wrapperJs = join(process.cwd(), ".test-build", "src", "mcp-log-wrapper.js");
    const run = spawnSync(
      process.execPath,
      [
        wrapperJs,
        "--log",
        logPath,
        "--",
        process.execPath,
        "-e",
        "console.error('[SandboxDebug] Connection allowed to github.com:443'); console.error('[SandboxDebug] Connection blocked to evil.com:443');",
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0);

    const after = readServerLogs(logsDir, "wrapped-server");
    assert.equal(after.allowedCount, 1); // Only Connection allowed (startup is info)
    assert.equal(after.blockedCount, 1);

    // Non-graceful signal exit is not masked as 0
    const sigRun = spawnSync(
      process.execPath,
      [
        wrapperJs,
        "--log",
        logPath,
        "--",
        process.execPath,
        "-e",
        "process.kill(process.pid, 'SIGKILL')",
      ],
      { encoding: "utf8" },
    );
    assert.equal(sigRun.status, 1);

    // Missing -- argument exits non-zero cleanly
    const badRun = spawnSync(process.execPath, [wrapperJs, "--log", logPath], { encoding: "utf8" });
    assert.equal(badRun.status, 1);
  });

  it("hardens config against prototype pollution, invalid domains, control chars, and injects mandatory denyWrite", () => {
    assert.equal(isSafeObjectKey("filesystem"), true);
    assert.equal(isSafeObjectKey("__proto__"), false);
    assert.equal(isSafeObjectKey("constructor"), false);
    assert.equal(isSafeObjectKey("prototype"), false);
    assert.equal(isSafeObjectKey("bad\nkey"), false);

    assert.equal(sanitizeDomainPattern("*.GitHub.com."), "*.github.com");
    assert.equal(sanitizeDomainPattern("localhost"), "localhost");
    assert.equal(sanitizeDomainPattern("*"), undefined);
    assert.equal(sanitizeDomainPattern("https://evil.com"), undefined);
    assert.equal(sanitizeDomainPattern("evil.com/path"), undefined);
    assert.equal(sanitizeDomainPattern("evil.com\n"), undefined);

    const dir = makeTempDir("mcp-sandbox-sec-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.configPath,
      JSON.stringify({
        srtCommand: ["srt", "bad\ncmd"],
        template: {
          network: {
            allowedDomains: ["*", "https://bad.com", "good.example.com"],
            deniedDomains: ["bad\x00.com"],
          },
          filesystem: {
            allowRead: [".", "/bad\npath"],
            denyRead: ["~/.ssh"],
            allowWrite: ["/tmp"],
            denyWrite: [".env"],
          },
        },
        servers: {
          __proto__: { enabled: true },
          constructor: { enabled: true },
          valid: { enabled: true },
        },
      }),
      "utf8",
    );

    const detailed = loadMcpSandboxConfigDetailed(paths.configPath);
    assert.equal(detailed.parseError, undefined);
    assert.deepEqual(detailed.config.srtCommand, ["srt"]);
    assert.deepEqual(detailed.config.template.network.allowedDomains, ["good.example.com"]);
    assert.deepEqual(detailed.config.template.filesystem.allowRead, ["."]);
    assert.equal(Object.prototype.hasOwnProperty.call(detailed.config.servers, "__proto__"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(detailed.config.servers, "constructor"), false);
    assert.equal(detailed.config.servers.valid?.enabled, true);

    const mandatory = getMandatoryProtectedWritePaths(paths);
    const profilePath = writeServerProfileFile(
      paths.profilesDir,
      "valid",
      detailed.config.template,
      mandatory,
    );
    const profileJson = JSON.parse(readFileSync(profilePath, "utf8"));
    assert.ok(profileJson.filesystem.denyWrite.includes(paths.configPath));
    assert.ok(profileJson.filesystem.denyWrite.includes(paths.profilesDir));
    assert.ok(profileJson.filesystem.denyWrite.includes(paths.logsDir));
    assert.ok(profileJson.filesystem.denyWrite.includes(join(paths.configDir, "leak-guard.json")));
    assert.ok(profileJson.filesystem.denyWrite.includes(join(paths.configDir, "leak-guard-audit.jsonl")));
    assert.ok(profileJson.filesystem.denyWrite.includes(".opencode/leak-guard.json"));
    if (process.platform !== "win32") {
      assert.equal(statSync(profilePath).mode & 0o777, 0o600);
    }
  });

  it("protects the per-project config path when a project directory is set", () => {
    const dir = makeTempDir("mcp-sandbox-protect-project-");
    const projectDir = makeTempDir("mcp-sandbox-protect-project-cwd-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir }, projectDir);
    assert.ok(paths.projectConfigPath);
    assert.ok(getMandatoryProtectedWritePaths(paths).includes(paths.projectConfigPath!));

    const noProject = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });
    assert.equal(noProject.projectConfigPath, undefined);
    assert.ok(getMandatoryProtectedWritePaths(noProject).every((p) => typeof p === "string"));
  });

  it("ignores directories and non-executable files in PATH", () => {
    const binDir = makeTempDir("mcp-sandbox-path-");
    mkdirSync(join(binDir, "srt"));
    const nonExec = join(binDir, "node");
    writeFileSync(nonExec, "#!/bin/sh\n", "utf8");
    chmodSync(nonExec, 0o644);
    assert.equal(findExecutableInPath("srt", { PATH: binDir }), undefined);
    if (process.platform !== "win32") {
      assert.equal(findExecutableInPath("node", { PATH: binDir }), undefined);
    }
  });

  it("sanitizes log injection, bounds pending writes, guards symlinks, and hides secret CLI args", async () => {
    const dirtyMsg = "\x1b[31mRED\x1b[0m\nnewline\x07bell";
    assert.equal(sanitizeLogMessage(dirtyMsg), "RED newline bell");
    assert.equal(sanitizeLogMessage("a".repeat(MAX_LOG_MESSAGE_CHARS + 50)).length, MAX_LOG_MESSAGE_CHARS);

    const logsDir = makeTempDir("mcp-sandbox-sec-logs-");
    const logPath = getServerLogPath(logsDir, "flood");
    const writer = createBoundedLogWriter(logPath, 64 * 1024, 2);
    for (let i = 0; i < 20; i++) {
      writer.write({ ts: 1000 + i, kind: "info", message: `msg-${i}` });
    }
    await writer.flush();
    const res = readServerLogs(logsDir, "flood");
    assert.ok(res.entries.length <= 2);

    // Symlink guard on write and read
    const targetFile = join(logsDir, "outside.txt");
    writeFileSync(targetFile, "untouched", "utf8");
    const symLogPath = getServerLogPath(logsDir, "sym");
    symlinkSync(targetFile, symLogPath);
    const symWriter = createBoundedLogWriter(symLogPath, 4096);
    symWriter.write({ ts: 1, kind: "blocked", message: "should not overwrite target" });
    await symWriter.flush();
    assert.equal(readFileSync(targetFile, "utf8"), "untouched");
    assert.deepEqual(readServerLogs(logsDir, "sym").entries, []);

    // Wrapper logs server --name rather than secret CLI args
    const wrapperJs = join(process.cwd(), ".test-build", "src", "mcp-log-wrapper.js");
    const secLogPath = getServerLogPath(logsDir, "secret-srv");
    const run = spawnSync(
      process.execPath,
      [
        wrapperJs,
        "--log",
        secLogPath,
        "--name",
        "github-local",
        "--",
        process.execPath,
        "-e",
        "/* --api-key SECRET_TOKEN_123 */",
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0);
    const rawLog = readFileSync(secLogPath, "utf8");
    assert.ok(rawLog.includes("github-local"));
    assert.equal(rawLog.includes("SECRET_TOKEN_123"), false);
  });

  it("rotates log files when maxBytes is exceeded and supports filtering and clearing", async () => {
    const logsDir = makeTempDir("mcp-sandbox-logs-");
    const logPath = getServerLogPath(logsDir, "filesystem");

    const writer = createBoundedLogWriter(logPath, 220);
    for (let i = 0; i < 10; i++) {
      writer.write({
        ts: 1000 + i,
        kind: i % 2 === 0 ? "allowed" : "blocked",
        message: `event-${i}-${"x".repeat(40)}`,
      });
    }
    await writer.flush();

    assert.equal(existsSync(logPath), true);
    assert.equal(existsSync(`${logPath}.1`), true);

    const all = readServerLogs(logsDir, "filesystem", { filter: "all", limit: 50 });
    assert.ok(all.entries.length > 0);
    assert.ok(all.allowedCount > 0);
    assert.ok(all.blockedCount > 0);
    assert.ok(all.sizeBytes > 0);

    const blockedOnly = readServerLogs(logsDir, "filesystem", { filter: "blocked", limit: 50 });
    assert.ok(blockedOnly.entries.every((e) => e.kind === "blocked"));

    clearServerLogs(logsDir, "filesystem");
    assert.equal(existsSync(logPath), false);
    assert.equal(existsSync(`${logPath}.1`), false);
  });
});

describe("rpc helpers", () => {
  it("parses records, errors, list inputs, and action results", () => {
    assert.equal(isRecord({ a: 1 }), true);
    assert.equal(isRecord(null), false);
    assert.equal(isRecord([]), false);

    assert.equal(formatRpcError(new Error("boom")), "boom");
    assert.equal(formatRpcError("oops"), "oops");
    assert.equal(formatRpcError(42), "42");

    assert.deepEqual(parseListInput("a.com, b.com\na.com\n  c.com  "), ["a.com", "b.com", "c.com"]);
    assert.equal(formatListInput(["a.com", "b.com"]), "a.com, b.com");

    assert.deepEqual(parseActionResult("bad"), { ok: false, message: "Invalid RPC response" });
    assert.deepEqual(parseActionResult({ ok: true, message: "done", status: { localCount: 1 } }), {
      ok: true,
      message: "done",
      status: { localCount: 1 },
    });
    assert.deepEqual(parseActionResult({ ok: false }), {
      ok: false,
      message: "",
      status: undefined,
    });
  });
});

describe("createMcpSandboxPlugin", () => {
  function setupMockContext(
    initialServers: Record<string, any>,
    options: { listThrows?: boolean; emitThrows?: boolean } = {},
  ) {
    let transformCallback: ((editor: any) => void) | undefined;
    let executeBeforeHook: ((event: any) => Promise<void> | void) | undefined;
    let rpcHandlers: Record<string, (input: unknown, ctx: any) => Promise<any>> = {};
    let reloadCount = 0;
    const emittedEvents: Array<{ name: string; payload: unknown }> = [];

    const runTransform = () => {
      const cloned = structuredClone(initialServers);
      if (!transformCallback) return cloned;
      const editor = {
        list: () => Object.entries(cloned),
        get: (name: string) => cloned[name],
        set: (name: string, cfg: any) => {
          cloned[name] = cfg;
        },
        update: (name: string, fn: (cfg: any) => void) => {
          if (cloned[name]) fn(cloned[name]);
        },
        remove: (name: string) => {
          delete cloned[name];
        },
      };
      transformCallback(editor);
      return cloned;
    };

    const mockCtx: any = {
      location: { directory: "/tmp" },
      mcp: {
        list: async () => {
          if (options.listThrows) throw new Error("mcp list failed");
          return {
            location: { directory: "/tmp" },
            data: Object.keys(initialServers).map((name) => ({
              name,
              status:
                name === "disabledLocal"
                  ? { status: "failed", error: "disabled" }
                  : { status: "connected" },
            })),
          };
        },
        transform: async (cb: (editor: any) => void) => {
          transformCallback = cb;
          runTransform();
          return { dispose: async () => {} };
        },
        reload: async () => {
          reloadCount++;
          runTransform();
        },
      },
      rpc: {
        register: async (_def: any, handlers: any) => {
          rpcHandlers = handlers;
          return {
            dispose: async () => {},
            events: {
              emit: async (name: string, payload: unknown) => {
                if (options.emitThrows) throw new Error("emit failed");
                emittedEvents.push({ name, payload });
              },
            },
          };
        },
      },
      tool: {
        hook: async (name: string, cb: (event: any) => Promise<void> | void) => {
          if (name === "execute.before") {
            executeBeforeHook = cb;
          }
          return { dispose: async () => {} };
        },
      },
    };

    return {
      mockCtx,
      runTransform,
      runExecuteBefore: async (tool: string, input: unknown = {}) => {
        if (!executeBeforeHook) return;
        await executeBeforeHook({ tool, input });
      },
      getReloadCount: () => reloadCount,
      getHandlers: () => rpcHandlers,
      getEmittedEvents: () => emittedEvents,
    };
  }

  it("distinguishes local vs remote MCP servers, supports bulk, template, preset, and per-server actions", async () => {
    const configDir = makeTempDir("mcp-sandbox-plugin-");
    const harness = setupMockContext({
      filesystem: {
        type: "local",
        command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
        cwd: "/workspace",
      },
      git: {
        type: "local",
        command: ["uvx", "mcp-server-git"],
      },
      disabledLocal: {
        type: "local",
        command: ["node", "disabled.js"],
        disabled: true,
      },
      linear: {
        type: "remote",
        url: "https://mcp.linear.app/sse",
      },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const initialStatus = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(initialStatus.localCount, 3);
    assert.equal(initialStatus.remoteCount, 1);
    assert.equal(initialStatus.sandboxedCount, 0);
    assert.equal(initialStatus.servers.find((s) => s.name === "filesystem")?.runtimeStatus, "connected");
    assert.equal(initialStatus.servers.find((s) => s.name === "disabledLocal")?.runtimeStatus, "failed");

    // One-click enable all local servers (remote must be skipped)
    const enableAllRes = await handlers.enableAllLocal!({}, {});
    assert.equal(enableAllRes.ok, true);
    assert.equal(enableAllRes.status.sandboxedCount, 3);
    assert.equal(harness.getReloadCount(), 1);

    const profilePathFor = (cmd: readonly string[]) => {
      const idx = cmd.indexOf("--settings");
      assert.notEqual(idx, -1);
      return cmd[idx + 1]!;
    };

    // Transformed MCP configs: enabled local wrapped, disabledLocal untouched, remote untouched
    const transformed = harness.runTransform();
    assert.ok(transformed.filesystem.command.includes("--log"));
    assert.ok(transformed.filesystem.command.includes("srt"));
    assert.ok(transformed.git.command.includes("srt"));
    assert.deepEqual(transformed.disabledLocal.command, ["node", "disabled.js"]);
    assert.deepEqual(transformed.linear, {
      type: "remote",
      url: "https://mcp.linear.app/sse",
    });

    // Toggle individual server off & back on
    const toggleOff = await handlers.toggleServer!({ name: "git", enabled: false }, {});
    assert.equal(toggleOff.ok, true);
    assert.equal(toggleOff.status.sandboxedCount, 2);
    const toggleOn = await handlers.toggleServer!({ name: "git" }, {});
    assert.equal(toggleOn.ok, true);
    assert.equal(toggleOn.status.sandboxedCount, 3);

    // Validation errors for missing/unknown/remote names
    assert.equal((await handlers.toggleServer!({}, {})).ok, false);
    assert.equal((await handlers.toggleServer!({ name: "nonexistent" }, {})).ok, false);
    assert.equal((await handlers.toggleServer!({ name: "linear", enabled: true }, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({}, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({ name: "nonexistent" }, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({ name: "linear" }, {})).ok, false);
    assert.equal((await handlers.updateServerConfig!({}, {})).ok, false);
    assert.equal((await handlers.updateServerConfig!({ name: "nonexistent", config: {} }, {})).ok, false);
    assert.equal((await handlers.updateServerConfig!({ name: "linear", config: {} }, {})).ok, false);

    // Concurrent RPC mutations are serialized without losing either update
    await Promise.all([
      handlers.toggleServer!({ name: "filesystem", enabled: false }, {}),
      handlers.toggleServer!({ name: "git", enabled: true }, {}),
    ]);
    const afterConcurrent = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(
      afterConcurrent.servers.find((s) => s.name === "filesystem")?.sandboxEnabled,
      false,
    );
    assert.equal(afterConcurrent.servers.find((s) => s.name === "git")?.sandboxEnabled, true);
    await handlers.toggleServer!({ name: "filesystem", enabled: true }, {});

    // Individual server customization differs from other servers and template
    const customConfig = createDefaultTemplate();
    customConfig.network.allowedDomains = ["api.github.com"];
    customConfig.filesystem.allowWrite = ["/workspace", "/tmp"];
    await handlers.updateServerConfig!({ name: "git", config: customConfig }, {});

    const afterCustom = harness.runTransform();
    const gitProfileJson = JSON.parse(readFileSync(profilePathFor(afterCustom.git.command), "utf8"));
    const fsProfileJson = JSON.parse(readFileSync(profilePathFor(afterCustom.filesystem.command), "utf8"));
    assert.deepEqual(gitProfileJson.network.allowedDomains, ["api.github.com"]);
    assert.deepEqual(fsProfileJson.network.allowedDomains, []);

    // Apply preset to template and apply template to one server
    const badPreset = await handlers.applyPresetToTemplate!({ presetId: "invalid" }, {});
    assert.equal(badPreset.ok, false);
    const goodPreset = await handlers.applyPresetToTemplate!({ presetId: "networked-npm" }, {});
    assert.equal(goodPreset.ok, true);

    await handlers.applyTemplateToServer!({ name: "filesystem" }, {});
    const afterTemplateOne = harness.runTransform();
    const fsProfileJson2 = JSON.parse(
      readFileSync(profilePathFor(afterTemplateOne.filesystem.command), "utf8"),
    );
    assert.ok(fsProfileJson2.network.allowedDomains.includes("registry.npmjs.org"));

    // Update template and apply to all local servers
    const newTemplate = createDefaultTemplate();
    newTemplate.network.allowedDomains = ["example.org"];
    await handlers.updateTemplate!({ template: newTemplate }, {});
    const applyAllRes = await handlers.applyTemplateToAll!({ enable: true }, {});
    assert.equal(applyAllRes.ok, true);

    const afterApplyAll = harness.runTransform();
    const gitProfileJson2 = JSON.parse(readFileSync(profilePathFor(afterApplyAll.git.command), "utf8"));
    assert.deepEqual(gitProfileJson2.network.allowedDomains, ["example.org"]);

    // ensureConfigFile creates mcp-sandbox.json when missing
    const freshConfigDir = makeTempDir("mcp-sandbox-ensure-");
    const freshHarness = setupMockContext({ filesystem: { type: "local", command: ["npx", "fs"] } });
    const freshPlugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: freshConfigDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });
    const freshCleanup = await freshPlugin.setup(freshHarness.mockCtx);
    const ensured = await freshHarness.getHandlers().ensureConfigFile!({}, {});
    assert.equal(ensured.ok, true);
    assert.equal(existsSync(ensured.path), true);

    // Saving config or applying template without explicit enable keeps new server unsandboxed
    const freshHandlers = freshHarness.getHandlers();
    const saveWithoutEnable = await freshHandlers.updateServerConfig!(
      { name: "filesystem", config: createDefaultTemplate() },
      {},
    );
    assert.equal(saveWithoutEnable.ok, true);
    assert.equal(saveWithoutEnable.status.servers[0]?.sandboxEnabled, false);
    const applyWithoutEnable = await freshHandlers.applyTemplateToAll!({}, {});
    assert.equal(applyWithoutEnable.ok, true);
    assert.equal(applyWithoutEnable.status.servers[0]?.sandboxEnabled, false);
    if (typeof freshCleanup === "function") await freshCleanup();

    // Reload MCPs explicitly
    const reloadRes = await handlers.reloadMcps!({}, {});
    assert.equal(reloadRes.ok, true);

    // Server logs RPC (getServerLogs & clearServerLogs) rejects missing/unknown/remote
    assert.equal((await handlers.getServerLogs!({}, {})).ok, false);
    assert.equal((await handlers.getServerLogs!({ name: "nonexistent" }, {})).ok, false);
    assert.equal((await handlers.getServerLogs!({ name: "linear" }, {})).ok, false);
    const fsLogs = await handlers.getServerLogs!({ name: "filesystem", filter: "allowed", limit: 50 }, {});
    assert.equal(fsLogs.ok, true);
    assert.equal((await handlers.clearServerLogs!({}, {})).ok, false);
    assert.equal((await handlers.clearServerLogs!({ name: "nonexistent" }, {})).ok, false);
    assert.equal((await handlers.clearServerLogs!({ name: "linear" }, {})).ok, false);
    assert.equal((await handlers.clearServerLogs!({ name: "filesystem" }, {})).ok, true);

    // Disable all local servers
    const disableAllRes = await handlers.disableAllLocal!({}, {});
    assert.equal(disableAllRes.status.sandboxedCount, 0);
    const afterDisable = harness.runTransform();
    assert.deepEqual(afterDisable.filesystem.command, [
      "npx",
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "/workspace",
    ]);

    if (typeof cleanup === "function") await cleanup();
  });

  it("handles unavailable srt runner and mcp.list / event emit errors gracefully", async () => {
    const configDir = makeTempDir("mcp-sandbox-unavail-");
    const harness = setupMockContext(
      {
        filesystem: { type: "local", command: ["npx", "fs"] },
      },
      { listThrows: true, emitThrows: true },
    );

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: false, source: "unavailable", command: [] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const status = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(status.srtAvailable, false);
    assert.equal(status.servers[0]?.runtimeStatus, "unknown");

    const enableAll = await handlers.enableAllLocal!({}, {});
    assert.equal(enableAll.ok, false);
    assert.equal((await handlers.toggleServer!({ name: "filesystem", enabled: true }, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({ name: "filesystem", enable: true }, {})).ok, false);
    assert.equal((await handlers.applyTemplateToAll!({ enable: true }, {})).ok, false);
    assert.equal(
      (await handlers.updateServerConfig!({ name: "filesystem", config: createDefaultTemplate(), enabled: true }, {})).ok,
      false,
    );
    const beforeDiskEnable = harness.runTransform();
    assert.equal(beforeDiskEnable.filesystem.disabled, undefined);

    // Fail-closed: when runner is unavailable and config on disk has enabled: true, transform disables it
    saveMcpSandboxConfig(status.configPath, {
      template: createDefaultTemplate(),
      servers: { filesystem: { enabled: true, config: createDefaultTemplate() } },
    });
    const transformed = harness.runTransform();
    assert.deepEqual(transformed.filesystem.command, ["npx", "fs"]);
    assert.equal(transformed.filesystem.disabled, true);

    if (typeof cleanup === "function") await cleanup();
  });

  it("fails closed on malformed config at startup and refuses to overwrite corrupted config", async () => {
    const configDir = makeTempDir("mcp-sandbox-corrupt-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configPath, "{ broken json", "utf8");

    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
      linear: { type: "remote", url: "https://mcp.linear.app/sse" },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const transformed = harness.runTransform();
    assert.equal(transformed.filesystem.disabled, true);
    assert.equal(transformed.linear.disabled, undefined);

    const status = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.ok(status.configError);

    // Mutating RPCs refuse to overwrite corrupted mcp-sandbox.json
    assert.equal((await handlers.enableAllLocal!({}, {})).ok, false);
    assert.equal((await handlers.updateTemplate!({ template: createDefaultTemplate() }, {})).ok, false);
    assert.equal((await handlers.ensureConfigFile!({}, {})).ok, false);
    assert.equal(readFileSync(paths.configPath, "utf8"), "{ broken json");

    if (typeof cleanup === "function") await cleanup();
  });

  it("keeps enforcing lastGoodConfig when mcp-sandbox.json becomes corrupted mid-session", async () => {
    const configDir = makeTempDir("mcp-sandbox-lastgood-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    await handlers.enableAllLocal!({}, {});

    // Corrupt config file after good load
    writeFileSync(paths.configPath, "{ corrupted", "utf8");
    const transformed = harness.runTransform();
    assert.ok(transformed.filesystem.command.includes("srt"));
    assert.notEqual(transformed.filesystem.disabled, true);

    assert.equal((await handlers.disableAllLocal!({}, {})).ok, false);
    assert.equal(readFileSync(paths.configPath, "utf8"), "{ corrupted");

    if (typeof cleanup === "function") await cleanup();
  });

  it("persists showBubble and showHeaderButton preferences and fails closed on malformed config", async () => {
    const configDir = makeTempDir("mcp-sandbox-ui-prefs-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    // Default to true when omitted from mcp-sandbox.json
    const initial = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(initial.showBubble, true);
    assert.equal(initial.showHeaderButton, true);

    // Hide both via RPC and verify persistence on disk
    const hideBubble = await handlers.setShowBubble!({ show: false }, {});
    assert.equal(hideBubble.ok, true);
    assert.equal(hideBubble.status.showBubble, false);
    assert.equal(hideBubble.status.showHeaderButton, true);

    const hideHeader = await handlers.setShowHeaderButton!({ show: false }, {});
    assert.equal(hideHeader.ok, true);
    assert.equal(hideHeader.status.showBubble, false);
    assert.equal(hideHeader.status.showHeaderButton, false);

    const reloadedConfig = loadMcpSandboxConfig(paths.configPath);
    assert.equal(reloadedConfig.showBubble, false);
    assert.equal(reloadedConfig.showHeaderButton, false);

    // Re-enable both
    const showBubble = await handlers.setShowBubble!({ show: true }, {});
    assert.equal(showBubble.ok, true);
    assert.equal(showBubble.status.showBubble, true);

    const showHeader = await handlers.setShowHeaderButton!({ show: true }, {});
    assert.equal(showHeader.ok, true);
    assert.equal(showHeader.status.showHeaderButton, true);

    const reloadedAfterShow = loadMcpSandboxConfig(paths.configPath);
    assert.equal(reloadedAfterShow.showBubble, undefined);
    assert.equal(reloadedAfterShow.showHeaderButton, undefined);

    // Fail-closed: refuse to overwrite malformed config
    writeFileSync(paths.configPath, "{ invalid json", "utf8");
    assert.equal((await handlers.setShowBubble!({ show: false }, {})).ok, false);
    assert.equal((await handlers.setShowHeaderButton!({ show: false }, {})).ok, false);
    assert.equal(readFileSync(paths.configPath, "utf8"), "{ invalid json");

    if (typeof cleanup === "function") await cleanup();
  });

  it("blocks remote and local MCP servers via transform and execute.before (including batch) and supports blockAll", async () => {
    const configDir = makeTempDir("mcp-sandbox-blocking-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
      linear: { type: "remote", url: "https://mcp.linear.app/sse" },
      context7: { type: "remote", url: "https://mcp.context7.com/mcp" },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    // Block a single remote server
    const blockLinear = await handlers.blockServer!({ name: "linear", blocked: true }, {});
    assert.equal(blockLinear.ok, true);
    assert.equal(blockLinear.status.blockedCount, 1);
    assert.equal(
      blockLinear.status.servers.find((s: { name: string }) => s.name === "linear")?.blocked,
      true,
    );

    const afterSingleBlock = harness.runTransform();
    assert.equal(afterSingleBlock.linear, undefined);
    assert.ok(afterSingleBlock.context7);
    assert.ok(afterSingleBlock.filesystem);

    // execute.before blocks linear tools directly and inside batch, while allowing context7 & built-ins
    await assert.rejects(() => harness.runExecuteBefore("linear_list_issues", {}), /blocked/i);
    await assert.rejects(
      () =>
        harness.runExecuteBefore("batch", {
          tool_calls: [
            { tool: "read", parameters: { filePath: "a.txt" } },
            { tool: "linear_create_issue", parameters: { title: "x" } },
          ],
        }),
      /blocked/i,
    );
    await harness.runExecuteBefore("context7_query-docs", {});
    await harness.runExecuteBefore("bash", { command: "echo ok" });

    // Block all remote servers + default remote blocking, but allow explicit allowlist override
    const blockRemote = await handlers.blockAllRemote!({}, {});
    assert.equal(blockRemote.ok, true);
    assert.equal(blockRemote.status.blockRemoteByDefault, true);
    assert.equal(blockRemote.status.blockedCount, 2);
    await assert.rejects(() => harness.runExecuteBefore("context7_query-docs", {}), /blocked/i);

    const unblockRemote = await handlers.unblockAllRemote!({}, {});
    assert.equal(unblockRemote.ok, true);
    assert.equal(unblockRemote.status.blockRemoteByDefault, false);
    assert.equal(unblockRemote.status.blockedCount, 0);

    const setDefaultRemote = await handlers.setBlockRemoteByDefault!({ block: true }, {});
    assert.equal(setDefaultRemote.ok, true);
    assert.equal(setDefaultRemote.status.blockRemoteByDefault, true);
    // Existing explicitly-unblocked servers remain allowed; blockAllRemote re-blocks all remote servers.
    await harness.runExecuteBefore("context7_query-docs", {});
    const reblockRemote = await handlers.blockAllRemote!({}, {});
    assert.equal(reblockRemote.ok, true);
    assert.equal(reblockRemote.status.blockedCount, 2);
    await assert.rejects(() => harness.runExecuteBefore("context7_query-docs", {}), /blocked/i);

    const allowContext7 = await handlers.blockServer!({ name: "context7", blocked: false }, {});
    assert.equal(allowContext7.ok, true);
    const afterAllowContext7 = harness.runTransform();
    assert.ok(afterAllowContext7.context7);
    assert.equal(afterAllowContext7.linear, undefined);
    await harness.runExecuteBefore("context7_query-docs", {});

    // Block everything (local + remote)
    const blockAllRes = await handlers.blockAll!({}, {});
    assert.equal(blockAllRes.ok, true);
    assert.equal(blockAllRes.status.blockedCount, 3);
    assert.equal(blockAllRes.status.blockAllByDefault, true);
    const afterBlockAll = harness.runTransform();
    assert.deepEqual(Object.keys(afterBlockAll), []);
    await assert.rejects(() => harness.runExecuteBefore("filesystem_read_file", {}), /blocked/i);
    await assert.rejects(() => harness.runExecuteBefore("context7_query-docs", {}), /blocked/i);

    // Unblock all
    const unblockAllRes = await handlers.unblockAll!({}, {});
    assert.equal(unblockAllRes.ok, true);
    assert.equal(unblockAllRes.status.blockedCount, 0);
    const afterUnblockAll = harness.runTransform();
    assert.ok(afterUnblockAll.filesystem);
    assert.ok(afterUnblockAll.linear);
    assert.ok(afterUnblockAll.context7);
    await harness.runExecuteBefore("linear_list_issues", {});

    if (typeof cleanup === "function") await cleanup();
  });

  it("keeps the blocked flag when server entries are rewritten by other mutations", async () => {
    const configDir = makeTempDir("mcp-sandbox-blocked-preserved-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const blockRes = await handlers.blockServer!({ name: "filesystem", blocked: true }, {});
    assert.equal(blockRes.ok, true);

    const stillBlocked = (res: any) =>
      res.status?.servers.find((s: { name: string }) => s.name === "filesystem")?.blocked === true;

    // Rewriting a server entry must not silently unblock it.
    assert.ok(stillBlocked(await handlers.toggleServer!({ name: "filesystem", enabled: true }, {})));
    assert.ok(stillBlocked(await handlers.enableAllLocal!({}, {})));
    assert.ok(stillBlocked(await handlers.applyTemplateToServer!({ name: "filesystem" }, {})));
    assert.ok(
      stillBlocked(
        await handlers.updateServerConfig!(
          { name: "filesystem", config: createDefaultTemplate() },
          {},
        ),
      ),
    );
    assert.ok(stillBlocked(await handlers.applyTemplateToAll!({}, {})));

    // The block is still enforced after every rewrite.
    const afterMutations = harness.runTransform();
    assert.equal(afterMutations.filesystem, undefined);

    if (typeof cleanup === "function") await cleanup();
  });

  it("uninstalls configured MCP servers from opencode.json and opencode.jsonc (preserving comments)", async () => {
    const configDir = makeTempDir("mcp-sandbox-uninstall-cfg-");
    const projectDir = makeTempDir("mcp-sandbox-uninstall-proj-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });

    // Global opencode.json (0o600 permissions should be preserved after uninstall)
    const globalOpenCodePath = `${configDir}/opencode.json`;
    writeFileSync(
      globalOpenCodePath,
      JSON.stringify(
        {
          mcp: {
            linear: { type: "remote", url: "https://mcp.linear.app/sse" },
            keepGlobal: { type: "local", command: ["npx", "keep"] },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    chmodSync(globalOpenCodePath, 0o600);

    // Project opencode.jsonc with comments
    const projectOpenCodeJsonc = `${projectDir}/opencode.jsonc`;
    writeFileSync(
      projectOpenCodeJsonc,
      `{
  // Project MCP configuration
  "mcp": {
    "filesystem": {
      "type": "local",
      "command": ["npx", "fs"]
    },
    // Keep this server
    "git": {
      "type": "local",
      "command": ["uvx", "mcp-server-git"]
    }
  }
}
`,
      "utf8",
    );

    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
      git: { type: "local", command: ["uvx", "mcp-server-git"] },
      linear: { type: "remote", url: "https://mcp.linear.app/sse" },
    });
    harness.mockCtx.location = { directory: projectDir };

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    // Sandbox filesystem first so a profile file and config entry exist
    const toggleFs = await handlers.toggleServer!({ name: "filesystem", enabled: true }, {});
    const fsProfilePath = toggleFs.status.servers.find((s: { name: string }) => s.name === "filesystem")?.profilePath;
    assert.ok(fsProfilePath);
    assert.equal(existsSync(fsProfilePath), true);

    // Uninstall filesystem (from opencode.jsonc)
    const uninstallFs = await handlers.uninstallServer!({ name: "filesystem" }, {});
    assert.equal(uninstallFs.ok, true);
    assert.equal(existsSync(fsProfilePath), false);
    const jsoncAfter = readFileSync(projectOpenCodeJsonc, "utf8");
    assert.ok(jsoncAfter.includes("// Project MCP configuration"));
    assert.ok(jsoncAfter.includes("// Keep this server"));
    assert.equal(jsoncAfter.includes('"filesystem"'), false);
    assert.equal(jsoncAfter.includes('"git"'), true);

    // Uninstall linear (from global opencode.json)
    const uninstallLinear = await handlers.uninstallServer!({ name: "linear" }, {});
    assert.equal(uninstallLinear.ok, true);
    assert.equal(statSync(globalOpenCodePath).mode & 0o777, 0o600);
    const globalParsed = JSON.parse(readFileSync(globalOpenCodePath, "utf8"));
    assert.equal(globalParsed.mcp.linear, undefined);
    assert.ok(globalParsed.mcp.keepGlobal);

    // Uninstalling nonexistent server fails cleanly
    const uninstallMissing = await handlers.uninstallServer!({ name: "nonexistent" }, {});
    assert.equal(uninstallMissing.ok, false);

    if (typeof cleanup === "function") await cleanup();
  });

  it("checkUpdates and updatePlugin RPCs report and apply updates", async () => {
    const configDir = makeTempDir("mcp-sandbox-updates-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });
    const updated: string[] = [];

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async (pkg) =>
        pkg === "@bramvanoploo/opencode-mcp-sandbox" ? "99.0.0" : undefined,
      updatePlugin: async (pkg) => {
        updated.push(pkg);
      },
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const checked = (await handlers.checkUpdates!({}, {})) as McpSandboxStatusPayload;
    assert.equal(checked.selfUpdate?.latestVersion, "99.0.0");
    assert.equal(checked.selfUpdate?.updateAvailable, true);

    const badTarget = await handlers.updatePlugin!({ id: "not-a-plugin" }, {});
    assert.equal(badTarget.ok, false);

    const applied = await handlers.updatePlugin!({ id: "opencode-mcp-sandbox" }, {});
    assert.equal(applied.ok, true);
    assert.deepEqual(updated, ["@bramvanoploo/opencode-mcp-sandbox"]);
    assert.equal((applied.status as McpSandboxStatusPayload).selfUpdate?.updateAvailable, false);

    if (typeof cleanup === "function") await cleanup();
  });

  it("emits changed event when mcp.transform discovers a different set of servers", async () => {
    const configDir = makeTempDir("mcp-sandbox-transform-emit-");
    const servers: Record<string, any> = {
      filesystem: { type: "local", command: ["npx", "fs"] },
    };
    const harness = setupMockContext(servers);

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    assert.equal(harness.getEmittedEvents().length, 0);

    // Adding a server and running transform changes discovered keys and emits "changed".
    servers.linear = { type: "remote", url: "https://mcp.linear.app/sse" };
    harness.runTransform();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(harness.getEmittedEvents(), [{ name: "changed", payload: {} }]);

    // Re-running transform with the same discovered server names should not emit another changed event.
    harness.runTransform();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(harness.getEmittedEvents().length, 1);

    if (typeof cleanup === "function") await cleanup();
  });

  it("persists loadProjectConfig as an explicit opt-in and defaults to off", async () => {
    const configDir = makeTempDir("mcp-sandbox-load-project-config-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });
    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    try {
      const initial = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
      assert.equal(initial.loadProjectConfig, false);
      assert.equal(initial.globalConfig?.loadProjectConfig, false);

      const on = (await handlers.setLoadProjectConfig!({ enabled: true }, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      assert.equal(on.ok, true);
      assert.equal(on.status.loadProjectConfig, true);
      const rawOn = JSON.parse(readFileSync(join(configDir, "mcp-sandbox.json"), "utf8"));
      assert.equal(rawOn.loadProjectConfig, true);

      const off = (await handlers.setLoadProjectConfig!({ enabled: false }, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      assert.equal(off.status.loadProjectConfig, false);
      const rawOff = JSON.parse(readFileSync(join(configDir, "mcp-sandbox.json"), "utf8"));
      assert.notEqual(rawOff.loadProjectConfig, true);
    } finally {
      if (typeof cleanup === "function") await cleanup();
    }
  });

  it("rejects project-scope changes the merge would ignore and writes no divergent override", async () => {
    const configDir = makeTempDir("mcp-sandbox-project-reject-");
    const projectDir = makeTempDir("mcp-sandbox-project-reject-proj-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
    });
    harness.mockCtx.location = { directory: projectDir };

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    try {
      const enabled = (await handlers.toggleServer!({ name: "filesystem", enabled: true }, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      assert.equal(enabled.ok, true);
      assert.equal((await handlers.setLoadProjectConfig!({ enabled: true }, {})).ok, true);

      const projectPath = enabled.status.projectConfigPath!;
      assert.ok(projectPath);

      // Disabling a globally sandboxed server from project scope cannot stick.
      const reject = (await handlers.toggleServer!(
        { name: "filesystem", enabled: false, scope: "project" },
        {},
      )) as { ok: boolean; message: string };
      assert.equal(reject.ok, false);
      assert.match(reject.message, /Global settings keep "filesystem" sandboxed/);
      assert.equal(existsSync(projectPath), false);

      // Unblocking a globally blocked server is rejected the same way.
      const blockRes = (await handlers.blockServer!({ name: "filesystem", blocked: true }, {})) as {
        ok: boolean;
      };
      assert.equal(blockRes.ok, true);
      const rejectUnblock = (await handlers.blockServer!(
        { name: "filesystem", blocked: false, scope: "project" },
        {},
      )) as { ok: boolean; message: string };
      assert.equal(rejectUnblock.ok, false);
      assert.match(rejectUnblock.message, /Global settings keep "filesystem" blocked/);
      assert.equal(existsSync(projectPath), false);

      // Global scope still applies the change.
      const globalOff = (await handlers.toggleServer!({ name: "filesystem", enabled: false }, {})) as {
        ok: boolean;
      };
      assert.equal(globalOff.ok, true);
    } finally {
      if (typeof cleanup === "function") await cleanup();
    }
  });

  it("disableAllLocal in project scope reports servers global settings keep sandboxed", async () => {
    const configDir = makeTempDir("mcp-sandbox-disable-project-");
    const projectDir = makeTempDir("mcp-sandbox-disable-project-proj-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
      git: { type: "local", command: ["uvx", "git"] },
    });
    harness.mockCtx.location = { directory: projectDir };

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    try {
      const enable = (await handlers.enableAllLocal!({}, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      assert.equal(enable.ok, true);
      assert.equal(enable.status.sandboxedCount, 2);
      assert.equal((await handlers.setLoadProjectConfig!({ enabled: true }, {})).ok, true);

      const res = (await handlers.disableAllLocal!({ scope: "project", target: "all" }, {})) as {
        ok: boolean;
        message: string;
        status: McpSandboxStatusPayload;
      };
      assert.equal(res.ok, true);
      assert.match(res.message, /0 local MCP server\(s\)/);
      assert.match(res.message, /2 still sandboxed by global settings/);
      assert.equal(res.status.sandboxedCount, 2);
    } finally {
      if (typeof cleanup === "function") await cleanup();
    }
  });

  it("unblockAll counts only servers it actually unblocked", async () => {
    const configDir = makeTempDir("mcp-sandbox-unblock-count-");
    const harness = setupMockContext({
      filesystem: { type: "local", command: ["npx", "fs"] },
      git: { type: "local", command: ["uvx", "git"] },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    try {
      await handlers.blockServer!({ name: "filesystem", blocked: true }, {});
      const res = (await handlers.unblockAll!({ target: "global" }, {})) as {
        ok: boolean;
        message: string;
        status: McpSandboxStatusPayload;
      };
      assert.equal(res.ok, true);
      assert.match(res.message, /Unblocked 1 global MCP server\(s\)/);
      const fsStatus = res.status.servers.find((s) => s.name === "filesystem");
      assert.equal(fsStatus?.blocked, false);
    } finally {
      if (typeof cleanup === "function") await cleanup();
    }
  });

  it("writes srt profiles to per-project directories so same server names do not collide", async () => {
    const configDir = makeTempDir("mcp-sandbox-profiles-cfg-");
    const dirA = makeTempDir("mcp-sandbox-profiles-a-");
    const dirB = makeTempDir("mcp-sandbox-profiles-b-");
    const servers: Record<string, any> = {
      filesystem: { type: "local", command: ["npx", "fs"] },
    };

    const harnessA = setupMockContext(servers);
    harnessA.mockCtx.location = { directory: dirA };
    const pluginA = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });
    const cleanupA = await pluginA.setup(harnessA.mockCtx);

    const harnessB = setupMockContext(servers);
    harnessB.mockCtx.location = { directory: dirB };
    const pluginB = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });
    const cleanupB = await pluginB.setup(harnessB.mockCtx);

    try {
      const resA = (await harnessA.getHandlers().toggleServer!({ name: "filesystem", enabled: true }, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      const resB = (await harnessB.getHandlers().toggleServer!({ name: "filesystem", enabled: true }, {})) as {
        ok: boolean;
        status: McpSandboxStatusPayload;
      };
      assert.equal(resA.ok, true);
      assert.equal(resB.ok, true);

      const pathA = resA.status.servers.find((s) => s.name === "filesystem")?.profilePath;
      const pathB = resB.status.servers.find((s) => s.name === "filesystem")?.profilePath;
      assert.ok(pathA && pathB);
      assert.notEqual(pathA, pathB);
      assert.equal(existsSync(pathA), true);
      assert.equal(existsSync(pathB), true);
      assert.ok(pathA.startsWith(join(configDir, "mcp-sandbox", "profiles")));
      assert.ok(pathB.startsWith(join(configDir, "mcp-sandbox", "profiles")));
    } finally {
      if (typeof cleanupA === "function") await cleanupA();
      if (typeof cleanupB === "function") await cleanupB();
    }
  });

  it("status payload reports project scope fields and per-server definedIn", async () => {
    const configDir = makeTempDir("mcp-sandbox-payload-");
    const projectDir = makeTempDir("mcp-sandbox-payload-proj-");
    writeFileSync(
      join(configDir, "opencode.json"),
      JSON.stringify({ mcp: { fs: { type: "local", command: ["npx", "fs"] } } }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "opencode.json"),
      JSON.stringify({ mcp: { projOnly: { type: "local", command: ["npx", "p"] } } }),
      "utf8",
    );
    const harness = setupMockContext({
      fs: { type: "local", command: ["npx", "fs"] },
      projOnly: { type: "local", command: ["npx", "p"] },
      solo: { type: "local", command: ["npx", "solo"] },
    });
    harness.mockCtx.location = { directory: projectDir };
    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
      fetchLatestVersion: async () => undefined,
    });
    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();
    try {
      const status = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
      assert.equal(status.projectConfigPath, join(projectDir, ".opencode", "mcp-sandbox.json"));
      assert.equal(status.projectConfigExists, false);
      assert.deepEqual(status.projectOverrideKeys, []);
      assert.equal(status.loadProjectConfig, false);
      assert.equal(status.globalConfig?.loadProjectConfig, false);
      const byName = new Map(status.servers.map((s) => [s.name, s]));
      assert.equal(byName.get("fs")?.definedIn, "global");
      assert.equal(byName.get("projOnly")?.definedIn, "project");
      assert.equal(byName.get("solo")?.definedIn, undefined);
    } finally {
      if (typeof cleanup === "function") await cleanup();
    }
  });
});

describe("project config merge and scope targeting", () => {
  it("ignores the project config unless loadProjectConfig is explicitly enabled", () => {
    const dir = makeTempDir("mcp-sandbox-merge-unit-");
    const globalPath = join(dir, "mcp-sandbox.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(globalPath, "{}\n", "utf8");
    writeFileSync(projectPath, JSON.stringify({ servers: { filesystem: { enabled: true } } }), "utf8");

    const off = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(off.config.servers.filesystem, undefined);
    assert.deepEqual(off.projectOverrideKeys, []);

    writeFileSync(globalPath, JSON.stringify({ loadProjectConfig: false }), "utf8");
    const explicitOff = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(explicitOff.config.servers.filesystem, undefined);

    writeFileSync(globalPath, JSON.stringify({ loadProjectConfig: true }), "utf8");
    const on = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(on.config.servers.filesystem?.enabled, true);
    assert.deepEqual(on.projectOverrideKeys, ["servers.filesystem"]);
  });

  it("merges project overrides so global sandboxing and blocking always win", () => {
    const dir = makeTempDir("mcp-sandbox-merge-tighten-");
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        loadProjectConfig: true,
        blockRemoteByDefault: true,
        servers: {
          sandboxed: { enabled: true },
          blockedOne: { enabled: true, blocked: true },
        },
      }),
      "utf8",
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        blockRemoteByDefault: false,
        servers: {
          sandboxed: { enabled: false },
          blockedOne: { blocked: false },
          newOne: { enabled:true },
        },
      }),
      "utf8",
    );

    const merged = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(merged.config.servers.sandboxed?.enabled, true);
    assert.equal(merged.config.servers.blockedOne?.blocked, true);
    assert.equal(merged.config.servers.newOne?.enabled, true);
    assert.equal(merged.config.blockRemoteByDefault, true);
    assert.ok(merged.projectOverrideKeys.includes("blockRemoteByDefault"));
  });

  it("serverMatchesTarget applies the shared scope filter", () => {
    assert.equal(serverMatchesTarget(undefined, false, "all"), true);
    assert.equal(serverMatchesTarget("global", false, "global"), true);
    assert.equal(serverMatchesTarget("global", false, "project"), false);
    assert.equal(serverMatchesTarget("project", false, "project"), true);
    assert.equal(serverMatchesTarget("both", false, "project"), true);
    assert.equal(serverMatchesTarget("both", false, "global"), true);
    assert.equal(serverMatchesTarget(undefined, true, "project"), true);
    assert.equal(serverMatchesTarget(undefined, false, "project"), false);
    assert.equal(serverMatchesTarget(undefined, false, "global"), true);
    assert.equal(serverMatchesTarget(undefined, true, "global"), false);
    assert.equal(serverMatchesTarget("project", false, "global"), false);
  });

  it("does not record an override key for a project entry identical to global", () => {
    const dir = makeTempDir("mcp-sandbox-merge-identical-");
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        loadProjectConfig: true,
        servers: { identical: { enabled: false }, changed: { enabled: false } },
      }),
      "utf8",
    );
    writeFileSync(
      projectPath,
      JSON.stringify({ servers: { identical: { enabled: false }, changed: { enabled: true } } }),
      "utf8",
    );

    const merged = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(merged.config.servers.identical?.enabled, false);
    assert.equal(merged.config.servers.changed?.enabled, true);
    assert.ok(merged.projectOverrideKeys.includes("servers.changed"));
    assert.ok(!merged.projectOverrideKeys.includes("servers.identical"));
  });

  it("persists an explicit project blocked:false that the global entry lacks", () => {
    const dir = makeTempDir("mcp-sandbox-save-unblock-");
    const globalPath = join(dir, "global.json");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      globalPath,
      JSON.stringify({
        loadProjectConfig: true,
        blockAllByDefault: true,
        servers: { fs: { enabled: true } },
      }),
      "utf8",
    );

    const globalConfig = loadMcpSandboxConfig(globalPath);
    const nextConfig = structuredClone(globalConfig);
    nextConfig.servers.fs = { ...nextConfig.servers.fs, blocked: false };
    saveMcpSandboxProjectOverrides(projectPath, nextConfig, globalConfig);

    const saved = JSON.parse(readFileSync(projectPath, "utf8"));
    assert.equal(saved.servers.fs.blocked, false);

    const merged = loadMergedMcpSandboxConfig(globalPath, projectPath);
    assert.equal(merged.config.servers.fs?.blocked, false);
  });

  it("resets all project overrides to an empty file", () => {
    const dir = makeTempDir("mcp-sandbox-reset-all-");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      projectPath,
      JSON.stringify({ blockAllByDefault: true, servers: { fs: { blocked: false } } }),
      "utf8",
    );
    resetMcpSandboxProjectOverrides(projectPath);
    assert.equal(readFileSync(projectPath, "utf8"), "{}\n");
  });

  it("resets individual project override keys", () => {
    const dir = makeTempDir("mcp-sandbox-reset-keys-");
    const projectPath = join(dir, "project.json");
    writeFileSync(
      projectPath,
      JSON.stringify({
        blockAllByDefault: true,
        showBubble: false,
        servers: { fs: { blocked: false }, git: { enabled: true } },
      }),
      "utf8",
    );
    resetMcpSandboxProjectOverrides(projectPath, ["servers.fs"]);
    const after = JSON.parse(readFileSync(projectPath, "utf8"));
    assert.equal(after.servers.fs, undefined);
    assert.ok(after.servers.git);
    assert.equal(after.blockAllByDefault, true);
    assert.equal(after.showBubble, false);

    resetMcpSandboxProjectOverrides(projectPath, ["showBubble"]);
    const after2 = JSON.parse(readFileSync(projectPath, "utf8"));
    assert.equal(after2.showBubble, undefined);
    assert.ok(after2.servers.git);
  });

  it("classifies MCP servers as global, project, or both", () => {
    const globalDir = makeTempDir("mcp-sandbox-scopes-global-");
    const projectDir = makeTempDir("mcp-sandbox-scopes-project-");
    writeFileSync(
      join(globalDir, "opencode.json"),
      JSON.stringify({ mcp: { globalOnly: { type: "local" }, shared: { type: "local" } } }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "opencode.json"),
      JSON.stringify({ mcp: { projectOnly: { type: "local" }, shared: { type: "local" } } }),
      "utf8",
    );

    const scopes = getMcpServerOpenCodeScopes(globalDir, projectDir, {});
    assert.equal(scopes.get("globalOnly"), "global");
    assert.equal(scopes.get("projectOnly"), "project");
    assert.equal(scopes.get("shared"), "both");
  });
});
