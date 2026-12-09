import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface SrtNetworkConfig {
  allowedDomains: string[];
  deniedDomains: string[];
  allowLocalBinding: boolean;
  allowAllUnixSockets: boolean;
  allowUnixSockets: string[];
}

export interface SrtFilesystemConfig {
  denyRead: string[];
  allowRead: string[];
  allowWrite: string[];
  denyWrite: string[];
}

export interface SrtProfileConfig {
  network: SrtNetworkConfig;
  filesystem: SrtFilesystemConfig;
  allowPty: boolean;
  enableWeakerNestedSandbox: boolean;
}

export interface McpServerSandboxEntry {
  enabled: boolean;
  blocked?: boolean;
  config: SrtProfileConfig;
}

export interface McpSandboxConfigFile {
  srtCommand?: string[];
  showBubble?: boolean;
  showHeaderButton?: boolean;
  loadProjectConfig?: boolean;
  blockRemoteByDefault?: boolean;
  blockAllByDefault?: boolean;
  template: SrtProfileConfig;
  servers: Record<string, McpServerSandboxEntry>;
}

export interface LoadedMcpSandboxConfig {
  config: McpSandboxConfigFile;
  parseError?: string;
}

export type PresetId = "strict" | "workspace" | "networked-npm";

export interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  profile: SrtProfileConfig;
}

export interface ConfigPaths {
  configDir: string;
  configPath: string;
  projectConfigPath?: string;
  profilesDir: string;
  logsDir: string;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// Reject control characters (including NUL, CR, LF) that can corrupt sandbox profiles or spawn args.
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
// Valid hostname, wildcard domain (*.example.com), or IPv4/localhost pattern (no scheme/path/whitespace).
const DOMAIN_PATTERN_RE =
  /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export const PRESETS: readonly PresetDefinition[] = [
  {
    id: "strict",
    label: "Strict (No network, read workspace, write /tmp)",
    description:
      "Blocks all network access, blocks sensitive credential dirs, allows reading '.' and writing '/tmp'.",
    profile: {
      network: {
        allowedDomains: [],
        deniedDomains: [],
        allowLocalBinding: false,
        allowAllUnixSockets: false,
        allowUnixSockets: [],
      },
      filesystem: {
        denyRead: ["~/.ssh", "~/.aws", "~/.gnupg"],
        allowRead: ["."],
        allowWrite: ["/tmp"],
        denyWrite: [".env", ".env.*", "*.pem", "*.key"],
      },
      allowPty: false,
      enableWeakerNestedSandbox: false,
    },
  },
  {
    id: "workspace",
    label: "Workspace (No network, read/write workspace)",
    description:
      "Blocks network access and sensitive credential dirs, allows reading and writing in '.' and '/tmp'.",
    profile: {
      network: {
        allowedDomains: [],
        deniedDomains: [],
        allowLocalBinding: false,
        allowAllUnixSockets: false,
        allowUnixSockets: [],
      },
      filesystem: {
        denyRead: ["~/.ssh", "~/.aws", "~/.gnupg"],
        allowRead: ["."],
        allowWrite: [".", "/tmp"],
        denyWrite: [".env", ".env.*", "*.pem", "*.key"],
      },
      allowPty: false,
      enableWeakerNestedSandbox: false,
    },
  },
  {
    id: "networked-npm",
    label: "Networked (npm + GitHub, read workspace, write /tmp)",
    description:
      "Allows npm registry and GitHub domains while keeping filesystem writes restricted to '/tmp'.",
    profile: {
      network: {
        allowedDomains: ["registry.npmjs.org", "*.npmjs.org", "github.com", "*.github.com"],
        deniedDomains: [],
        allowLocalBinding: false,
        allowAllUnixSockets: false,
        allowUnixSockets: [],
      },
      filesystem: {
        denyRead: ["~/.ssh", "~/.aws", "~/.gnupg"],
        allowRead: ["."],
        allowWrite: ["/tmp"],
        denyWrite: [".env", ".env.*", "*.pem", "*.key"],
      },
      allowPty: false,
      enableWeakerNestedSandbox: false,
    },
  },
];

export function isSafeObjectKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_KEYS.has(key) && !CONTROL_CHARS_RE.test(key);
}

export function cloneProfile(profile: SrtProfileConfig): SrtProfileConfig {
  return {
    network: {
      allowedDomains: [...profile.network.allowedDomains],
      deniedDomains: [...profile.network.deniedDomains],
      allowLocalBinding: profile.network.allowLocalBinding,
      allowAllUnixSockets: profile.network.allowAllUnixSockets,
      allowUnixSockets: [...profile.network.allowUnixSockets],
    },
    filesystem: {
      denyRead: [...profile.filesystem.denyRead],
      allowRead: [...profile.filesystem.allowRead],
      allowWrite: [...profile.filesystem.allowWrite],
      denyWrite: [...profile.filesystem.denyWrite],
    },
    allowPty: profile.allowPty,
    enableWeakerNestedSandbox: profile.enableWeakerNestedSandbox,
  };
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

export function profilesEqual(a: SrtProfileConfig, b: SrtProfileConfig): boolean {
  return (
    a.allowPty === b.allowPty &&
    a.enableWeakerNestedSandbox === b.enableWeakerNestedSandbox &&
    a.network.allowLocalBinding === b.network.allowLocalBinding &&
    a.network.allowAllUnixSockets === b.network.allowAllUnixSockets &&
    stringArraysEqual(a.network.allowedDomains, b.network.allowedDomains) &&
    stringArraysEqual(a.network.deniedDomains, b.network.deniedDomains) &&
    stringArraysEqual(a.network.allowUnixSockets, b.network.allowUnixSockets) &&
    stringArraysEqual(a.filesystem.denyRead, b.filesystem.denyRead) &&
    stringArraysEqual(a.filesystem.allowRead, b.filesystem.allowRead) &&
    stringArraysEqual(a.filesystem.allowWrite, b.filesystem.allowWrite) &&
    stringArraysEqual(a.filesystem.denyWrite, b.filesystem.denyWrite)
  );
}

export function createDefaultTemplate(): SrtProfileConfig {
  return cloneProfile(PRESETS[0]!.profile);
}

export function getPresetById(id: PresetId): SrtProfileConfig | undefined {
  const found = PRESETS.find((preset) => preset.id === id);
  return found ? cloneProfile(found.profile) : undefined;
}

export function getConfigPaths(env: NodeJS.ProcessEnv = process.env, cwd?: string): ConfigPaths {
  const opencodeConfigDir = env.OPENCODE_CONFIG_DIR?.trim();
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const configDir = opencodeConfigDir
    ? resolve(opencodeConfigDir)
    : xdgConfigHome
      ? join(resolve(xdgConfigHome), "opencode")
      : join(homedir(), ".config", "opencode");

  return {
    configDir,
    configPath: join(configDir, "mcp-sandbox.json"),
    ...(cwd ? { projectConfigPath: join(resolve(cwd), ".opencode", "mcp-sandbox.json") } : {}),
    profilesDir: join(configDir, "mcp-sandbox", "profiles"),
    logsDir: join(configDir, "mcp-sandbox", "logs"),
  };
}

/**
 * Mandatory write-protected paths injected into every generated srt profile so
 * a sandboxed MCP server cannot tamper with OpenCode config, sandbox rules,
 * generated srt profiles, or its own audit logs.
 */
export function getMandatoryProtectedWritePaths(
  paths: ConfigPaths,
  extraProtectedPaths: readonly string[] = [],
): string[] {
  return [
    ...new Set([
      paths.configPath,
      ...(paths.projectConfigPath ? [paths.projectConfigPath] : []),
      paths.profilesDir,
      paths.logsDir,
      join(paths.configDir, "opencode.json"),
      join(paths.configDir, "opencode.jsonc"),
      join(paths.configDir, "sandbox.json"),
      join(paths.configDir, "leak-guard.json"),
      join(paths.configDir, "leak-guard-audit.jsonl"),
      join(paths.configDir, "leak-guard-audit.jsonl.1"),
      "opencode.json",
      "opencode.jsonc",
      ".opencode/opencode.json",
      ".opencode/opencode.jsonc",
      ".opencode/sandbox.json",
      ".opencode/leak-guard.json",
      ...extraProtectedPaths,
    ]),
  ];
}

function sanitizePathList(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const items = value
    .filter((item): item is string => typeof item === "string" && !CONTROL_CHARS_RE.test(item))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return [...new Set(items)];
}

export function sanitizeDomainPattern(raw: string): string | undefined {
  if (CONTROL_CHARS_RE.test(raw)) return undefined;
  const cleaned = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (!cleaned) return undefined;
  if (cleaned === "*") return undefined;
  if (!DOMAIN_PATTERN_RE.test(cleaned)) return undefined;
  return cleaned;
}

function sanitizeDomainList(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map(sanitizeDomainPattern)
    .filter((item): item is string => item !== undefined);
  return [...new Set(items)];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeProfile(
  raw: unknown,
  fallback: SrtProfileConfig = createDefaultTemplate(),
): SrtProfileConfig {
  if (!isRecord(raw)) return cloneProfile(fallback);
  const net = isRecord(raw.network) ? raw.network : {};
  const fs = isRecord(raw.filesystem) ? raw.filesystem : {};

  return {
    network: {
      allowedDomains: sanitizeDomainList(net.allowedDomains, fallback.network.allowedDomains),
      deniedDomains: sanitizeDomainList(net.deniedDomains, fallback.network.deniedDomains),
      allowLocalBinding:
        typeof net.allowLocalBinding === "boolean"
          ? net.allowLocalBinding
          : fallback.network.allowLocalBinding,
      allowAllUnixSockets:
        typeof net.allowAllUnixSockets === "boolean"
          ? net.allowAllUnixSockets
          : fallback.network.allowAllUnixSockets,
      allowUnixSockets: sanitizePathList(net.allowUnixSockets, fallback.network.allowUnixSockets),
    },
    filesystem: {
      denyRead: sanitizePathList(fs.denyRead, fallback.filesystem.denyRead),
      allowRead: sanitizePathList(fs.allowRead, fallback.filesystem.allowRead),
      allowWrite: sanitizePathList(fs.allowWrite, fallback.filesystem.allowWrite),
      denyWrite: sanitizePathList(fs.denyWrite, fallback.filesystem.denyWrite),
    },
    allowPty: typeof raw.allowPty === "boolean" ? raw.allowPty : fallback.allowPty,
    enableWeakerNestedSandbox:
      typeof raw.enableWeakerNestedSandbox === "boolean"
        ? raw.enableWeakerNestedSandbox
        : fallback.enableWeakerNestedSandbox,
  };
}

/**
 * Strip JSONC single-line (//) and block comments while preserving strings.
 */
export function stripJsonComments(input: string): string {
  let result = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        result += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    result += ch;
  }

  return result;
}

/**
 * Strip trailing commas before `}` or `]` while preserving strings.
 */
function stripTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) j++;
      if (input[j] === "}" || input[j] === "]") {
        continue;
      }
    }
    out += ch;
  }

  return out;
}

/**
 * Parse JSON or JSONC (comments + trailing commas).
 */
export function parseJsonc(input: string): unknown {
  return JSON.parse(stripTrailingCommas(stripJsonComments(input))) as unknown;
}

export function loadMcpSandboxConfigDetailed(configPath: string): LoadedMcpSandboxConfig {
  const defaultTemplate = createDefaultTemplate();
  if (!existsSync(configPath)) {
    return {
      config: {
        template: defaultTemplate,
        servers: Object.create(null) as Record<string, McpServerSandboxEntry>,
      },
    };
  }

  try {
    const rawText = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(stripJsonComments(rawText)) as unknown;
    if (!isRecord(parsed)) {
      return {
        config: {
          template: defaultTemplate,
          servers: Object.create(null) as Record<string, McpServerSandboxEntry>,
        },
        parseError: `Config file ${configPath} must contain a JSON object.`,
      };
    }

    const template = normalizeProfile(parsed.template, defaultTemplate);
    const servers = Object.create(null) as Record<string, McpServerSandboxEntry>;

    if (isRecord(parsed.servers)) {
      for (const [name, entry] of Object.entries(parsed.servers)) {
        if (!isSafeObjectKey(name) || !isRecord(entry)) continue;
        servers[name] = {
          enabled: entry.enabled === true,
          ...(typeof entry.blocked === "boolean" ? { blocked: entry.blocked } : {}),
          config: normalizeProfile(entry.config, template),
        };
      }
    }

    const srtCommand = Array.isArray(parsed.srtCommand)
      ? parsed.srtCommand
          .filter(
            (item): item is string =>
              typeof item === "string" &&
              item.trim().length > 0 &&
              !CONTROL_CHARS_RE.test(item),
          )
          .map((item) => item.trim())
      : undefined;

    const showBubble = parsed.showBubble !== false;
    const showHeaderButton = parsed.showHeaderButton !== false;
    // Opt-in: per-project configs are ignored unless explicitly enabled.
    const loadProjectConfig = parsed.loadProjectConfig === true;
    const blockRemoteByDefault = parsed.blockRemoteByDefault === true;
    const blockAllByDefault = parsed.blockAllByDefault === true;

    return {
      config: {
        ...(srtCommand && srtCommand.length > 0 ? { srtCommand } : {}),
        ...(showBubble ? {} : { showBubble: false }),
        ...(showHeaderButton ? {} : { showHeaderButton: false }),
        ...(loadProjectConfig ? { loadProjectConfig: true } : {}),
        ...(blockRemoteByDefault ? { blockRemoteByDefault: true } : {}),
        ...(blockAllByDefault ? { blockAllByDefault: true } : {}),
        template,
        servers,
      },
    };
  } catch (error) {
    return {
      config: {
        template: defaultTemplate,
        servers: Object.create(null) as Record<string, McpServerSandboxEntry>,
      },
      parseError: `Failed to parse ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function loadMcpSandboxConfig(configPath: string): McpSandboxConfigFile {
  return loadMcpSandboxConfigDetailed(configPath).config;
}

export interface WriteFileAtomicOptions {
  dirMode?: number;
  fileMode?: number;
}

/**
 * Atomically write a file by writing to a sibling temporary file and renaming.
 */
export function writeFileAtomic(
  filePath: string,
  content: string,
  options: WriteFileAtomicOptions = {},
): void {
  const dir = dirname(filePath);
  mkdirSync(dir, options.dirMode !== undefined ? { recursive: true, mode: options.dirMode } : { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(
      tmpPath,
      content,
      options.fileMode !== undefined ? { encoding: "utf8", mode: options.fileMode } : "utf8",
    );
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

/**
 * Atomically write a private (0o600) file inside a private (0o700) directory.
 */
export function writePrivateFileAtomic(filePath: string, content: string): void {
  writeFileAtomic(filePath, content, { dirMode: 0o700, fileMode: 0o600 });
}

export function saveMcpSandboxConfig(configPath: string, config: McpSandboxConfigFile): void {
  const cleanServers: Record<string, McpServerSandboxEntry> = {};
  for (const [name, entry] of Object.entries(config.servers)) {
    if (!isSafeObjectKey(name)) continue;
    cleanServers[name] = entry;
  }
  const serializable: McpSandboxConfigFile = {
    ...(config.srtCommand && config.srtCommand.length > 0 ? { srtCommand: config.srtCommand } : {}),
    ...(config.showBubble === false ? { showBubble: false } : {}),
    ...(config.showHeaderButton === false ? { showHeaderButton: false } : {}),
    ...(config.loadProjectConfig === true ? { loadProjectConfig: true } : {}),
    ...(config.blockRemoteByDefault ? { blockRemoteByDefault: true } : {}),
    ...(config.blockAllByDefault ? { blockAllByDefault: true } : {}),
    template: config.template,
    servers: cleanServers,
  };
  writePrivateFileAtomic(configPath, `${JSON.stringify(serializable, null, 2)}\n`);
}

function readRawJsoncObject(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined;
  const raw = readFileSync(filePath, "utf8");
  const parsed = parseJsonc(raw);
  return isRecord(parsed) ? parsed : undefined;
}

export function loadMergedMcpSandboxConfig(
  globalPath: string,
  projectPath?: string,
): LoadedMcpSandboxConfig & { globalConfig: McpSandboxConfigFile; projectOverrideKeys: string[] } {
  const globalLoaded = loadMcpSandboxConfigDetailed(globalPath);
  const globalConfig = globalLoaded.config;
  if (globalLoaded.parseError || globalConfig.loadProjectConfig !== true || !projectPath || !existsSync(projectPath)) {
    return { ...globalLoaded, globalConfig, projectOverrideKeys: [] };
  }

  let projectRaw: Record<string, unknown> | undefined;
  try {
    projectRaw = readRawJsoncObject(projectPath);
  } catch (error) {
    return {
      config: globalConfig,
      globalConfig,
      projectOverrideKeys: [],
      parseError: `Failed to parse ${projectPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!projectRaw) {
    return { config: globalConfig, globalConfig, projectOverrideKeys: [] };
  }

  const mergedServers: Record<string, McpServerSandboxEntry> = Object.create(null);
  for (const [k, v] of Object.entries(globalConfig.servers)) {
    mergedServers[k] = { ...v, config: cloneProfile(v.config) };
  }
  const projectOverrideKeys: string[] = [];

  if (typeof projectRaw.showBubble === "boolean") projectOverrideKeys.push("showBubble");
  if (typeof projectRaw.showHeaderButton === "boolean") projectOverrideKeys.push("showHeaderButton");
  if (typeof projectRaw.blockRemoteByDefault === "boolean") projectOverrideKeys.push("blockRemoteByDefault");
  if (typeof projectRaw.blockAllByDefault === "boolean") projectOverrideKeys.push("blockAllByDefault");
  if (isRecord(projectRaw.template)) projectOverrideKeys.push("template");

  if (isRecord(projectRaw.servers)) {
    for (const [name, rawEntry] of Object.entries(projectRaw.servers)) {
      if (!isSafeObjectKey(name) || !isRecord(rawEntry)) continue;
      const globalEntry = mergedServers[name];
      const baseConfig = globalEntry ? globalEntry.config : globalConfig.template;
      const projEnabled = typeof rawEntry.enabled === "boolean" ? rawEntry.enabled : (globalEntry?.enabled ?? false);
      const projBlocked = typeof rawEntry.blocked === "boolean" ? rawEntry.blocked : globalEntry?.blocked;
      const mergedEntry: McpServerSandboxEntry = {
        enabled: globalEntry?.enabled === true ? true : projEnabled,
        ...(globalEntry?.blocked === true || projBlocked === true
          ? { blocked: true }
          : projBlocked === false
            ? { blocked: false }
            : {}),
        config: isRecord(rawEntry.config) ? normalizeProfile(rawEntry.config, baseConfig) : cloneProfile(baseConfig),
      };
      mergedServers[name] = mergedEntry;
      // Only record an override key when the merged entry actually differs from the global entry,
      // so a project entry identical to global does not earn a misleading "Project" badge.
      const differs =
        !globalEntry ||
        mergedEntry.enabled !== globalEntry.enabled ||
        mergedEntry.blocked !== globalEntry.blocked ||
        !profilesEqual(mergedEntry.config, globalEntry.config);
      if (differs) projectOverrideKeys.push(`servers.${name}`);
    }
  }

  const merged: McpSandboxConfigFile = {
    ...globalConfig,
    ...(typeof projectRaw.showBubble === "boolean" ? { showBubble: projectRaw.showBubble } : {}),
    ...(typeof projectRaw.showHeaderButton === "boolean" ? { showHeaderButton: projectRaw.showHeaderButton } : {}),
    ...(globalConfig.blockRemoteByDefault || projectRaw.blockRemoteByDefault === true
      ? { blockRemoteByDefault: true }
      : {}),
    ...(globalConfig.blockAllByDefault || projectRaw.blockAllByDefault === true
      ? { blockAllByDefault: true }
      : {}),
    template: isRecord(projectRaw.template)
      ? normalizeProfile(projectRaw.template, globalConfig.template)
      : cloneProfile(globalConfig.template),
    servers: mergedServers,
  };

  return {
    config: merged,
    globalConfig,
    projectOverrideKeys,
  };
}

/**
 * Whether a server belongs to the given bulk-operation target. Shared by the
 * backend (plugin.ts) and the settings UI (gui.tsx) so both filter identically.
 */
export function serverMatchesTarget(
  definedIn: "global" | "project" | "both" | undefined,
  hasProjectOverride: boolean,
  target: "all" | "global" | "project",
): boolean {
  if (target === "all") return true;
  if (target === "project") {
    return definedIn === "project" || definedIn === "both" || hasProjectOverride;
  }
  return definedIn === "global" || definedIn === "both" || (!definedIn && !hasProjectOverride);
}

export function saveMcpSandboxProjectOverrides(
  projectPath: string,
  nextConfig: McpSandboxConfigFile,
  globalConfig: McpSandboxConfigFile,
): void {
  const out: Record<string, unknown> = {};
  if ((nextConfig.showBubble !== false) !== (globalConfig.showBubble !== false)) {
    out.showBubble = nextConfig.showBubble !== false;
  }
  if ((nextConfig.showHeaderButton !== false) !== (globalConfig.showHeaderButton !== false)) {
    out.showHeaderButton = nextConfig.showHeaderButton !== false;
  }
  if (Boolean(nextConfig.blockRemoteByDefault) !== Boolean(globalConfig.blockRemoteByDefault)) {
    out.blockRemoteByDefault = Boolean(nextConfig.blockRemoteByDefault);
  }
  if (Boolean(nextConfig.blockAllByDefault) !== Boolean(globalConfig.blockAllByDefault)) {
    out.blockAllByDefault = Boolean(nextConfig.blockAllByDefault);
  }
  if (!profilesEqual(nextConfig.template, globalConfig.template)) {
    out.template = nextConfig.template;
  }
  const serverOverrides: Record<string, McpServerSandboxEntry> = {};
  for (const [name, entry] of Object.entries(nextConfig.servers)) {
    if (!isSafeObjectKey(name)) continue;
    const gEntry = globalConfig.servers[name];
    // Strict compare: an explicit project `blocked: false` must be written even when the
    // global entry has no `blocked` key, otherwise the unblock is silently reverted on reload.
    const same =
      gEntry &&
      gEntry.enabled === entry.enabled &&
      gEntry.blocked === entry.blocked &&
      profilesEqual(gEntry.config, entry.config);
    if (!same) {
      serverOverrides[name] = entry;
    }
  }
  if (Object.keys(serverOverrides).length > 0) {
    out.servers = serverOverrides;
  }
  writePrivateFileAtomic(projectPath, `${JSON.stringify(out, null, 2)}\n`);
}

export function resetMcpSandboxProjectOverrides(projectPath: string, keys?: readonly string[]): void {
  if (!existsSync(projectPath)) return;
  if (!keys || keys.length === 0) {
    writePrivateFileAtomic(projectPath, "{}\n");
    return;
  }
  let raw: Record<string, unknown> = {};
  try {
    raw = readRawJsoncObject(projectPath) ?? {};
  } catch {
    raw = {};
  }
  const next: Record<string, unknown> = { ...raw };
  for (const key of keys) {
    if (key.startsWith("servers.")) {
      const serverName = key.slice("servers.".length);
      if (isRecord(next.servers)) {
        const copy = { ...next.servers };
        delete copy[serverName];
        if (Object.keys(copy).length === 0) delete next.servers;
        else next.servers = copy;
      }
    } else {
      delete next[key];
    }
  }
  writePrivateFileAtomic(projectPath, `${JSON.stringify(next, null, 2)}\n`);
}

export interface SrtSettingsJson {
  network: {
    allowedDomains: string[];
    deniedDomains: string[];
    allowLocalBinding?: boolean;
    allowAllUnixSockets?: boolean;
    allowUnixSockets?: string[];
  };
  filesystem: {
    denyRead: string[];
    allowRead: string[];
    allowWrite: string[];
    denyWrite: string[];
  };
  allowPty?: boolean;
  enableWeakerNestedSandbox?: boolean;
}

export function toSrtSettingsJson(
  profile: SrtProfileConfig,
  extraAllowRead: readonly string[] = [],
  extraDenyWrite: readonly string[] = [],
): SrtSettingsJson {
  const allowRead = [...new Set([...profile.filesystem.allowRead, ...extraAllowRead])];
  const denyWrite = [...new Set([...profile.filesystem.denyWrite, ...extraDenyWrite])];
  return {
    network: {
      allowedDomains: [...profile.network.allowedDomains],
      deniedDomains: [...profile.network.deniedDomains],
      ...(profile.network.allowLocalBinding ? { allowLocalBinding: true } : {}),
      ...(profile.network.allowAllUnixSockets ? { allowAllUnixSockets: true } : {}),
      ...(profile.network.allowUnixSockets.length > 0
        ? { allowUnixSockets: [...profile.network.allowUnixSockets] }
        : {}),
    },
    filesystem: {
      denyRead: [...profile.filesystem.denyRead],
      allowRead,
      allowWrite: [...profile.filesystem.allowWrite],
      denyWrite,
    },
    ...(profile.allowPty ? { allowPty: true } : {}),
    ...(profile.enableWeakerNestedSandbox ? { enableWeakerNestedSandbox: true } : {}),
  };
}

export function isServerBlocked(
  config: McpSandboxConfigFile,
  name: string,
  type: "local" | "remote",
): boolean {
  const entry = config.servers[name];
  if (entry?.blocked === true) return true;
  if (entry?.blocked === false) return false;
  if (config.blockAllByDefault === true) return true;
  if (type === "remote" && config.blockRemoteByDefault === true) return true;
  return false;
}
