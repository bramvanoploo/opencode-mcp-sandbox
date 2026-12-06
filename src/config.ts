import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  config: SrtProfileConfig;
}

export interface McpSandboxConfigFile {
  srtCommand?: string[];
  template: SrtProfileConfig;
  servers: Record<string, McpServerSandboxEntry>;
}

export type PresetId = "strict" | "workspace" | "networked-npm";

export interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  profile: SrtProfileConfig;
}

export const PRESETS: readonly PresetDefinition[] = [
  {
    id: "strict",
    label: "Strict (No network, read workspace, write /tmp)",
    description: "Blocks all network access, blocks sensitive credential dirs, allows reading '.' and writing '/tmp'.",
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
    description: "Blocks network access and sensitive credential dirs, allows reading and writing in '.' and '/tmp'.",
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
    description: "Allows npm registry and GitHub domains while keeping filesystem writes restricted to '/tmp'.",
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

export function getConfigPaths(env: NodeJS.ProcessEnv = process.env): {
  configDir: string;
  configPath: string;
  profilesDir: string;
} {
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
    profilesDir: join(configDir, "mcp-sandbox", "profiles"),
  };
}

function uniqueStrings(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return [...new Set(items)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeProfile(raw: unknown, fallback: SrtProfileConfig = createDefaultTemplate()): SrtProfileConfig {
  if (!isRecord(raw)) return cloneProfile(fallback);
  const net = isRecord(raw.network) ? raw.network : {};
  const fs = isRecord(raw.filesystem) ? raw.filesystem : {};

  return {
    network: {
      allowedDomains: uniqueStrings(net.allowedDomains, fallback.network.allowedDomains),
      deniedDomains: uniqueStrings(net.deniedDomains, fallback.network.deniedDomains),
      allowLocalBinding:
        typeof net.allowLocalBinding === "boolean"
          ? net.allowLocalBinding
          : fallback.network.allowLocalBinding,
      allowAllUnixSockets:
        typeof net.allowAllUnixSockets === "boolean"
          ? net.allowAllUnixSockets
          : fallback.network.allowAllUnixSockets,
      allowUnixSockets: uniqueStrings(net.allowUnixSockets, fallback.network.allowUnixSockets),
    },
    filesystem: {
      denyRead: uniqueStrings(fs.denyRead, fallback.filesystem.denyRead),
      allowRead: uniqueStrings(fs.allowRead, fallback.filesystem.allowRead),
      allowWrite: uniqueStrings(fs.allowWrite, fallback.filesystem.allowWrite),
      denyWrite: uniqueStrings(fs.denyWrite, fallback.filesystem.denyWrite),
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

export function loadMcpSandboxConfig(configPath: string): McpSandboxConfigFile {
  const defaultTemplate = createDefaultTemplate();
  if (!existsSync(configPath)) {
    return {
      template: defaultTemplate,
      servers: {},
    };
  }

  try {
    const rawText = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(stripJsonComments(rawText)) as unknown;
    if (!isRecord(parsed)) {
      return { template: defaultTemplate, servers: {} };
    }

    const template = normalizeProfile(parsed.template, defaultTemplate);
    const servers: Record<string, McpServerSandboxEntry> = {};

    if (isRecord(parsed.servers)) {
      for (const [name, entry] of Object.entries(parsed.servers)) {
        if (!isRecord(entry)) continue;
        servers[name] = {
          enabled: entry.enabled === true,
          config: normalizeProfile(entry.config, template),
        };
      }
    }

    const srtCommand = Array.isArray(parsed.srtCommand)
      ? parsed.srtCommand.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : undefined;

    return {
      ...(srtCommand && srtCommand.length > 0 ? { srtCommand } : {}),
      template,
      servers,
    };
  } catch {
    return {
      template: defaultTemplate,
      servers: {},
    };
  }
}

export function saveMcpSandboxConfig(configPath: string, config: McpSandboxConfigFile): void {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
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
): SrtSettingsJson {
  const allowRead = [...new Set([...profile.filesystem.allowRead, ...extraAllowRead])];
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
      denyWrite: [...profile.filesystem.denyWrite],
    },
    ...(profile.allowPty ? { allowPty: true } : {}),
    ...(profile.enableWeakerNestedSandbox ? { enableWeakerNestedSandbox: true } : {}),
  };
}
