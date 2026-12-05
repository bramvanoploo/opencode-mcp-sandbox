import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { toSrtSettingsJson, type SrtProfileConfig } from "./config.js";

export interface SrtRunnerInfo {
  available: boolean;
  source: "custom" | "path" | "bundled" | "unavailable";
  command: string[];
}

function findExecutableInPath(binName: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pathValue = env.PATH;
  if (!pathValue) return undefined;
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${binName}${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function resolveBundledSrtCliPath(): string | undefined {
  try {
    const entryUrl = import.meta.resolve("@carderne/sandbox-runtime");
    const cliPath = fileURLToPath(new URL("./cli.js", entryUrl));
    return existsSync(cliPath) ? cliPath : undefined;
  } catch {
    return undefined;
  }
}

function resolveBundledSeccompDir(): string[] {
  if (process.platform !== "linux" && process.platform !== "android") return [];
  try {
    const entryUrl = import.meta.resolve("@carderne/sandbox-runtime");
    const seccompDir = fileURLToPath(new URL("../vendor/seccomp", entryUrl));
    return existsSync(seccompDir) ? [seccompDir] : [];
  } catch {
    return [];
  }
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

  const pathBin = findExecutableInPath("srt", env);
  if (pathBin) {
    return {
      available: true,
      source: "path",
      command: [pathBin],
    };
  }

  const bundledCli = resolveBundledSrtCliPath();
  if (bundledCli) {
    // OpenCode runs as a compiled binary where process.execPath is opencode itself,
    // so we must invoke the bundled srt CLI with Node.js rather than process.execPath.
    const nodeBin = findExecutableInPath("node", env) ?? "node";
    return {
      available: true,
      source: "bundled",
      command: [nodeBin, bundledCli],
    };
  }

  return {
    available: false,
    source: "unavailable",
    command: [],
  };
}

export function sanitizeServerFileName(serverName: string): string {
  const base = serverName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const hash = createHash("sha256").update(serverName).digest("hex").slice(0, 8);
  return `${base || "mcp"}-${hash}.json`;
}

export function getServerProfilePath(profilesDir: string, serverName: string): string {
  return join(profilesDir, sanitizeServerFileName(serverName));
}

export function writeServerProfileFile(
  profilesDir: string,
  serverName: string,
  profile: SrtProfileConfig,
): string {
  mkdirSync(profilesDir, { recursive: true });
  const profilePath = getServerProfilePath(profilesDir, serverName);
  const seccompDirs = profile.filesystem.denyRead.length > 0 ? resolveBundledSeccompDir() : [];
  const json = toSrtSettingsJson(profile, seccompDirs);
  writeFileSync(profilePath, `${JSON.stringify(json, null, 2)}\n`, "utf8");
  return profilePath;
}

export function isWrappedWithSrt(command: readonly string[], profilePath: string): boolean {
  const settingsIdx = command.indexOf("--settings");
  if (settingsIdx === -1) return false;
  return command[settingsIdx + 1] === profilePath;
}

export function wrapCommandWithSrt(
  command: readonly string[],
  runner: readonly string[],
  profilePath: string,
): string[] {
  if (command.length === 0 || runner.length === 0) return [...command];
  if (isWrappedWithSrt(command, profilePath)) return [...command];
  return [...runner, "--settings", profilePath, "--", ...command];
}
