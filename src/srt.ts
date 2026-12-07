import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  toSrtSettingsJson,
  writePrivateFileAtomic,
  type SrtProfileConfig,
} from "./config.js";

export interface SrtRunnerInfo {
  available: boolean;
  source: "custom" | "path" | "bundled" | "unavailable";
  command: string[];
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform !== "win32") {
      accessSync(candidate, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function findExecutableInPath(
  binName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const pathValue = env.PATH;
  if (!pathValue) return undefined;
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${binName}${ext}`);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

let cachedBundledCliPath: string | null | undefined;
function resolveBundledSrtCliPath(): string | undefined {
  if (cachedBundledCliPath !== undefined) {
    return cachedBundledCliPath ?? undefined;
  }
  try {
    const entryUrl = import.meta.resolve("@bramvanoploo/sandbox-runtime");
    const cliPath = fileURLToPath(new URL("./cli.js", entryUrl));
    cachedBundledCliPath = existsSync(cliPath) ? cliPath : null;
  } catch {
    cachedBundledCliPath = null;
  }
  return cachedBundledCliPath ?? undefined;
}

let cachedSeccompDirs: string[] | undefined;
function resolveBundledSeccompDir(): string[] {
  if (cachedSeccompDirs !== undefined) return cachedSeccompDirs;
  if (process.platform !== "linux" && process.platform !== "android") {
    cachedSeccompDirs = [];
    return cachedSeccompDirs;
  }
  try {
    const entryUrl = import.meta.resolve("@bramvanoploo/sandbox-runtime");
    const seccompDir = fileURLToPath(new URL("../vendor/seccomp", entryUrl));
    cachedSeccompDirs = existsSync(seccompDir) ? [seccompDir] : [];
  } catch {
    cachedSeccompDirs = [];
  }
  return cachedSeccompDirs;
}

let cachedPluginDistDir: string | undefined;
function resolvePluginDistDir(): string | undefined {
  if (cachedPluginDistDir !== undefined) return cachedPluginDistDir;
  try {
    cachedPluginDistDir = dirname(fileURLToPath(import.meta.url));
  } catch {
    cachedPluginDistDir = undefined;
  }
  return cachedPluginDistDir;
}

export function resolveSrtRunner(
  customCommand?: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): SrtRunnerInfo {
  if (customCommand && customCommand.length > 0) {
    return {
      available: true,
      source: "custom",
      command: [...customCommand],
    };
  }

  const bundledCli = resolveBundledSrtCliPath();
  if (bundledCli) {
    // OpenCode runs as a compiled binary where process.execPath is opencode itself,
    // so we must invoke the bundled @bramvanoploo/sandbox-runtime CLI with Node.js.
    const nodeBin = findExecutableInPath("node", env) ?? "node";
    return {
      available: true,
      source: "bundled",
      command: [nodeBin, bundledCli],
    };
  }

  const pathBin = findExecutableInPath("srt", env);
  if (pathBin) {
    return {
      available: true,
      source: "path",
      command: [pathBin],
    };
  }

  return {
    available: false,
    source: "unavailable",
    command: [],
  };
}

export function sanitizeServerFileName(serverName: string, ext = ".json"): string {
  const base = serverName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const hash = createHash("sha256").update(serverName).digest("hex").slice(0, 8);
  return `${base || "mcp"}-${hash}${ext}`;
}

export function getServerProfilePath(profilesDir: string, serverName: string): string {
  return join(profilesDir, sanitizeServerFileName(serverName));
}

export function writeServerProfileFile(
  profilesDir: string,
  serverName: string,
  profile: SrtProfileConfig,
  mandatoryDenyWrite: readonly string[] = [],
): string {
  const profilePath = getServerProfilePath(profilesDir, serverName);
  const seccompDirs = profile.filesystem.denyRead.length > 0 ? resolveBundledSeccompDir() : [];
  const distDir = resolvePluginDistDir();
  const protectedWritePaths = distDir
    ? [...mandatoryDenyWrite, distDir]
    : [...mandatoryDenyWrite];
  const json = toSrtSettingsJson(profile, seccompDirs, protectedWritePaths);
  writePrivateFileAtomic(profilePath, `${JSON.stringify(json, null, 2)}\n`);
  return profilePath;
}

export function isWrappedWithSrt(command: readonly string[], profilePath: string): boolean {
  const settingsIdx = command.indexOf("--settings");
  if (settingsIdx === -1) return false;
  return command[settingsIdx + 1] === profilePath;
}

let cachedLogWrapperPath: string | null | undefined;
export function resolveLogWrapperPath(): string | undefined {
  if (cachedLogWrapperPath !== undefined) {
    return cachedLogWrapperPath ?? undefined;
  }
  try {
    const candidate = fileURLToPath(new URL("./mcp-log-wrapper.js", import.meta.url));
    cachedLogWrapperPath = existsSync(candidate) ? candidate : null;
  } catch {
    cachedLogWrapperPath = null;
  }
  return cachedLogWrapperPath ?? undefined;
}

export function wrapCommandWithSrt(
  command: readonly string[],
  runner: readonly string[],
  profilePath: string,
  options: {
    logPath?: string;
    nodeBin?: string;
    wrapperPath?: string;
    env?: NodeJS.ProcessEnv;
    serverName?: string;
  } = {},
): string[] {
  if (command.length === 0 || runner.length === 0) return [...command];
  if (isWrappedWithSrt(command, profilePath)) return [...command];
  const srtWrapped = [...runner, "--settings", profilePath, "--", ...command];
  const wrapperPath = options.wrapperPath ?? resolveLogWrapperPath();
  if (options.logPath && wrapperPath) {
    const nodeBin = options.nodeBin ?? findExecutableInPath("node", options.env) ?? "node";
    const wrapperArgs = [
      nodeBin,
      wrapperPath,
      "--log",
      options.logPath,
      ...(options.serverName ? ["--name", options.serverName] : []),
      "--",
      ...srtWrapped,
    ];
    return wrapperArgs;
  }
  return srtWrapped;
}
