import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { promisify } from "node:util";

import { parseJsonc } from "./config.js";

const execFileAsync = promisify(execFile);

export type CompanionPluginId = "opencode-sandbox" | "opencode-leak-guard";

export interface CompanionPluginDef {
  id: CompanionPluginId;
  packageName: string;
  title: string;
  summary: string;
  recommendation: string;
  repoUrl: string;
  npmUrl: string;
}

export interface CompanionPluginStatus extends CompanionPluginDef {
  installed: boolean;
  active: boolean;
  pendingRestart: boolean;
  failedError?: string;
}

export interface LoadedPluginInfo {
  id?: string;
  source?: {
    type?: string;
    target?: string;
    path?: string;
  };
  state?: {
    status?: string;
    error?: string;
  };
}

export const COMPANION_PLUGINS: readonly CompanionPluginDef[] = [
  {
    id: "opencode-sandbox",
    packageName: "@bramvanoploo/opencode-sandbox",
    title: "opencode-sandbox",
    summary: "OS-level sandboxing for file tools, shell commands, and initial webfetch URLs.",
    recommendation:
      "Strongly recommended: restricts which files, directories, shell commands, and network targets the agent's built-in tools can touch.",
    repoUrl: "https://github.com/bramvanoploo/opencode-sandbox",
    npmUrl: "https://www.npmjs.com/package/@bramvanoploo/opencode-sandbox",
  },
  {
    id: "opencode-leak-guard",
    packageName: "@bramvanoploo/opencode-leak-guard",
    title: "opencode-leak-guard",
    summary:
      "Closes websearch, webfetch redirect, remote Git reference, push, and outbound LLM secret leaks.",
    recommendation:
      "Strongly recommended: closes egress and secret-leak channels (websearch, webfetch redirects, remote references, and outbound LLM payloads) that MCP sandboxing alone does not cover.",
    repoUrl: "https://github.com/bramvanoploo/opencode-leak-guard",
    npmUrl: "https://www.npmjs.com/package/@bramvanoploo/opencode-leak-guard",
  },
];

function stripPackageVersion(spec: string): string {
  const trimmed = spec.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("@")) {
    const slashIdx = trimmed.indexOf("/");
    if (slashIdx === -1) return trimmed;
    const atIdx = trimmed.indexOf("@", slashIdx + 1);
    return atIdx === -1 ? trimmed : trimmed.slice(0, atIdx);
  }
  const atIdx = trimmed.indexOf("@");
  return atIdx === -1 ? trimmed : trimmed.slice(0, atIdx);
}

export function matchesCompanionSpec(spec: string, def: CompanionPluginDef): boolean {
  const trimmed = spec.trim();
  if (!trimmed) return false;

  const pkg = stripPackageVersion(trimmed);
  if (pkg === def.packageName || pkg === def.id) {
    return true;
  }

  const normalizedPath = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = basename(normalizedPath);
  return base === def.id || base === `${def.id}.js` || base === `${def.id}.ts`;
}

function readConfiguredPluginSpecs(configPaths: readonly string[]): string[] {
  const specs: string[] = [];
  for (const configPath of configPaths) {
    if (!configPath || !existsSync(configPath)) continue;
    try {
      const parsed = parseJsonc(readFileSync(configPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      for (const key of ["plugins", "plugin"] as const) {
        const value = record[key];
        if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === "string" && item.trim()) {
              specs.push(item.trim());
            }
          }
        }
      }
    } catch {
      // Ignore unparseable config files during companion detection.
    }
  }
  return specs;
}

function matchesLoadedPlugin(plugin: LoadedPluginInfo, def: CompanionPluginDef): boolean {
  if (plugin.id === def.id) return true;
  if (plugin.source?.type === "package" && typeof plugin.source.target === "string") {
    return matchesCompanionSpec(plugin.source.target, def);
  }
  if (plugin.source?.type === "local" && typeof plugin.source.path === "string") {
    return matchesCompanionSpec(plugin.source.path, def);
  }
  return false;
}

export function detectCompanionPlugins(
  loadedPlugins: ReadonlyArray<LoadedPluginInfo>,
  openCodeConfigPaths: readonly string[],
): CompanionPluginStatus[] {
  const configuredSpecs = readConfiguredPluginSpecs(openCodeConfigPaths);

  return COMPANION_PLUGINS.map((def) => {
    const loaded = loadedPlugins.find((p) => matchesLoadedPlugin(p, def));
    const configuredInFile = configuredSpecs.some((spec) => matchesCompanionSpec(spec, def));
    const failedError =
      loaded?.state?.status === "failed"
        ? (loaded.state.error ?? "Failed to load plugin")
        : undefined;
    const active = Boolean(loaded) && !failedError;
    const installed = active || configuredInFile || Boolean(failedError);
    const pendingRestart = configuredInFile && !active && !failedError;

    return {
      ...def,
      installed,
      active,
      pendingRestart,
      ...(failedError !== undefined ? { failedError } : {}),
    };
  });
}

export async function defaultInstallOpenCodePlugin(packageName: string): Promise<void> {
  await execFileAsync("opencode", ["plugin", "add", packageName], {
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
}

export async function installCompanionPlugins(
  target: CompanionPluginId | "all",
  currentStatuses: ReadonlyArray<CompanionPluginStatus>,
  installFn: (packageName: string) => Promise<void> = defaultInstallOpenCodePlugin,
): Promise<{ ok: boolean; message: string }> {
  const toInstall =
    target === "all"
      ? currentStatuses.filter((c) => !c.installed)
      : currentStatuses.filter((c) => c.id === target);

  if (toInstall.length === 0) {
    return {
      ok: true,
      message: "All companion plugins are already installed.",
    };
  }

  const installedNames: string[] = [];
  for (const plugin of toInstall) {
    if (plugin.installed && target !== "all") {
      return {
        ok: true,
        message: `${plugin.title} is already installed.`,
      };
    }
    try {
      await installFn(plugin.packageName);
      installedNames.push(plugin.title);
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { stderr?: string };
      if (err.code === "ENOENT") {
        return {
          ok: false,
          message: `OpenCode CLI ("opencode") was not found on PATH. Run manually: opencode plugin add ${plugin.packageName}`,
        };
      }
      const detail = err.stderr?.trim() || (error instanceof Error ? error.message : String(error));
      return {
        ok: false,
        message: `Failed to install ${plugin.packageName}: ${detail}`,
      };
    }
  }

  return {
    ok: true,
    message: `Installed ${installedNames.join(" and ")}. Restart OpenCode to activate.`,
  };
}
