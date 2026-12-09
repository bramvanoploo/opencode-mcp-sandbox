import { Rpc } from "@opencode/plugin/rpc";
import {
  TRIAD_PLUGIN_IDS,
  type EnrichedCompanionStatus,
  type PluginUpdateInfo,
} from "./companions.js";
import { isRecord, type PresetId, type SrtProfileConfig } from "./config.js";
import {
  formatSandboxLogEntry,
  type SandboxLogEntry,
  type SandboxLogFilter,
  type SandboxLogKind,
} from "./logs.js";

export { formatSandboxLogEntry, isRecord };
export type { PresetId, SandboxLogEntry, SandboxLogFilter, SandboxLogKind, SrtProfileConfig };

export interface ServerLogsPayload {
  ok: boolean;
  logPath: string;
  sizeBytes: number;
  allowedCount: number;
  blockedCount: number;
  entries: SandboxLogEntry[];
}

export interface McpServerStatusItem {
  name: string;
  type: "local" | "remote";
  sandboxable: boolean;
  sandboxEnabled: boolean;
  blocked?: boolean;
  hasCustomConfig: boolean;
  command?: string[];
  url?: string;
  cwd?: string;
  disabled: boolean;
  runtimeStatus: string;
  runtimeError?: string;
  profilePath?: string;
  definedIn?: "global" | "project" | "both";
  config: SrtProfileConfig;
}

export interface McpSandboxStatusPayload {
  srtAvailable: boolean;
  srtSource: "custom" | "path" | "bundled" | "unavailable";
  srtCommand: string[];
  configPath: string;
  projectConfigPath?: string;
  projectConfigExists?: boolean;
  projectProfilesDir: string;
  configError?: string;
  showBubble: boolean;
  showHeaderButton: boolean;
  loadProjectConfig?: boolean;
  blockRemoteByDefault?: boolean;
  blockAllByDefault?: boolean;
  projectOverrideKeys?: string[];
  globalConfig?: {
    showBubble: boolean;
    showHeaderButton: boolean;
    loadProjectConfig: boolean;
    blockRemoteByDefault: boolean;
    blockAllByDefault: boolean;
    template: SrtProfileConfig;
  };
  template: SrtProfileConfig;
  servers: McpServerStatusItem[];
  localCount: number;
  sandboxedCount: number;
  remoteCount: number;
  blockedCount?: number;
  companions?: EnrichedCompanionStatus[];
  selfUpdate?: PluginUpdateInfo;
}

const SRT_PROFILE_SCHEMA = {
  type: "object",
  properties: {
    network: {
      type: "object",
      properties: {
        allowedDomains: { type: "array", items: { type: "string" } },
        deniedDomains: { type: "array", items: { type: "string" } },
        allowLocalBinding: { type: "boolean" },
        allowAllUnixSockets: { type: "boolean" },
        allowUnixSockets: { type: "array", items: { type: "string" } },
      },
      required: [
        "allowedDomains",
        "deniedDomains",
        "allowLocalBinding",
        "allowAllUnixSockets",
        "allowUnixSockets",
      ],
      additionalProperties: false,
    },
    filesystem: {
      type: "object",
      properties: {
        denyRead: { type: "array", items: { type: "string" } },
        allowRead: { type: "array", items: { type: "string" } },
        allowWrite: { type: "array", items: { type: "string" } },
        denyWrite: { type: "array", items: { type: "string" } },
      },
      required: ["denyRead", "allowRead", "allowWrite", "denyWrite"],
      additionalProperties: false,
    },
    allowPty: { type: "boolean" },
    enableWeakerNestedSandbox: { type: "boolean" },
  },
  required: ["network", "filesystem", "allowPty", "enableWeakerNestedSandbox"],
  additionalProperties: false,
} as const;

const SERVER_STATUS_ITEM_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    type: { type: "string", enum: ["local", "remote"] },
    sandboxable: { type: "boolean" },
    sandboxEnabled: { type: "boolean" },
    blocked: { type: "boolean" },
    hasCustomConfig: { type: "boolean" },
    command: { type: "array", items: { type: "string" } },
    url: { type: "string" },
    cwd: { type: "string" },
    disabled: { type: "boolean" },
    runtimeStatus: { type: "string" },
    runtimeError: { type: "string" },
    profilePath: { type: "string" },
    definedIn: { type: "string", enum: ["global", "project", "both"] },
    config: SRT_PROFILE_SCHEMA,
  },
  required: [
    "name",
    "type",
    "sandboxable",
    "sandboxEnabled",
    "hasCustomConfig",
    "disabled",
    "runtimeStatus",
    "config",
  ],
  additionalProperties: false,
} as const;

const COMPANION_STATUS_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", enum: ["opencode-sandbox", "opencode-leak-guard"] },
    packageName: { type: "string" },
    title: { type: "string" },
    summary: { type: "string" },
    recommendation: { type: "string" },
    repoUrl: { type: "string" },
    npmUrl: { type: "string" },
    installed: { type: "boolean" },
    active: { type: "boolean" },
    pendingRestart: { type: "boolean" },
    failedError: { type: "string" },
    installedVersion: { type: "string" },
    latestVersion: { type: "string" },
    updateAvailable: { type: "boolean" },
  },
  required: [
    "id",
    "packageName",
    "title",
    "summary",
    "recommendation",
    "repoUrl",
    "npmUrl",
    "installed",
    "active",
    "pendingRestart",
  ],
  additionalProperties: false,
} as const;

const PLUGIN_UPDATE_INFO_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", enum: [...TRIAD_PLUGIN_IDS] },
    packageName: { type: "string" },
    title: { type: "string" },
    installedVersion: { type: "string" },
    latestVersion: { type: "string" },
    updateAvailable: { type: "boolean" },
    checkedAt: { type: "number" },
  },
  required: ["id", "packageName", "title", "updateAvailable"],
  additionalProperties: false,
} as const;

const STATUS_PAYLOAD_SCHEMA = {
  type: "object",
  properties: {
    srtAvailable: { type: "boolean" },
    srtSource: { type: "string", enum: ["custom", "path", "bundled", "unavailable"] },
    srtCommand: { type: "array", items: { type: "string" } },
    configPath: { type: "string" },
    projectConfigPath: { type: "string" },
    projectConfigExists: { type: "boolean" },
    projectProfilesDir: { type: "string" },
    configError: { type: "string" },
    showBubble: { type: "boolean" },
    showHeaderButton: { type: "boolean" },
    loadProjectConfig: { type: "boolean" },
    blockRemoteByDefault: { type: "boolean" },
    blockAllByDefault: { type: "boolean" },
    projectOverrideKeys: { type: "array", items: { type: "string" } },
    globalConfig: {
      type: "object",
      properties: {
        showBubble: { type: "boolean" },
        showHeaderButton: { type: "boolean" },
        loadProjectConfig: { type: "boolean" },
        blockRemoteByDefault: { type: "boolean" },
        blockAllByDefault: { type: "boolean" },
        template: SRT_PROFILE_SCHEMA,
      },
      additionalProperties: false,
    },
    template: SRT_PROFILE_SCHEMA,
    servers: { type: "array", items: SERVER_STATUS_ITEM_SCHEMA },
    localCount: { type: "number" },
    sandboxedCount: { type: "number" },
    remoteCount: { type: "number" },
    blockedCount: { type: "number" },
    companions: { type: "array", items: COMPANION_STATUS_SCHEMA },
    selfUpdate: PLUGIN_UPDATE_INFO_SCHEMA,
  },
  required: [
    "srtAvailable",
    "srtSource",
    "srtCommand",
    "configPath",
    "projectProfilesDir",
    "showBubble",
    "showHeaderButton",
    "template",
    "servers",
    "localCount",
    "sandboxedCount",
    "remoteCount",
  ],
  additionalProperties: false,
} as const;

const ACTION_RESULT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    message: { type: "string" },
    status: STATUS_PAYLOAD_SCHEMA,
  },
  required: ["ok", "message", "status"],
  additionalProperties: false,
} as const;

export const McpSandboxRpc = Rpc.define({
  id: "mcp-sandbox",
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: STATUS_PAYLOAD_SCHEMA,
    },
    toggleServer: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          enabled: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    enableAllLocal: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    disableAllLocal: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    applyTemplateToServer: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          enable: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    applyTemplateToAll: {
      input: {
        type: "object",
        properties: {
          enable: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    updateTemplate: {
      input: {
        type: "object",
        properties: {
          template: SRT_PROFILE_SCHEMA,
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["template"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    setShowBubble: {
      input: {
        type: "object",
        properties: {
          show: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["show"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    setShowHeaderButton: {
      input: {
        type: "object",
        properties: {
          show: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["show"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    setLoadProjectConfig: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    resetProjectOverrides: {
      input: {
        type: "object",
        properties: {
          resetKeys: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    blockServer: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          blocked: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    blockAllRemote: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    unblockAllRemote: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    blockAll: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    unblockAll: {
      input: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["global", "project"] },
          target: { type: "string", enum: ["all", "global", "project"] },
        },
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    setBlockRemoteByDefault: {
      input: {
        type: "object",
        properties: {
          block: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["block"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    uninstallServer: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    applyPresetToTemplate: {
      input: {
        type: "object",
        properties: {
          presetId: { type: "string", enum: ["strict", "workspace", "networked-npm"] },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["presetId"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    updateServerConfig: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          config: SRT_PROFILE_SCHEMA,
          enabled: { type: "boolean" },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["name", "config"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    reloadMcps: {
      input: { type: "object", additionalProperties: false },
      output: ACTION_RESULT_SCHEMA,
    },
    installCompanion: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", enum: ["opencode-sandbox", "opencode-leak-guard", "all"] },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    checkUpdates: {
      input: { type: "object", additionalProperties: false },
      output: STATUS_PAYLOAD_SCHEMA,
    },
    updatePlugin: {
      input: {
        type: "object",
        properties: {
          id: {
            type: "string",
            enum: [...TRIAD_PLUGIN_IDS, "all"],
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: ACTION_RESULT_SCHEMA,
    },
    getServerLogs: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          filter: { type: "string", enum: ["all", "allowed", "blocked", "info"] },
          limit: { type: "number" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          logPath: { type: "string" },
          sizeBytes: { type: "number" },
          allowedCount: { type: "number" },
          blockedCount: { type: "number" },
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                ts: { type: "number" },
                kind: { type: "string", enum: ["allowed", "blocked", "info"] },
                message: { type: "string" },
              },
              required: ["ts", "kind", "message"],
              additionalProperties: false,
            },
          },
        },
        required: ["ok", "logPath", "sizeBytes", "allowedCount", "blockedCount", "entries"],
        additionalProperties: false,
      },
    },
    clearServerLogs: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          message: { type: "string" },
        },
        required: ["ok", "message"],
        additionalProperties: false,
      },
    },
    ensureConfigFile: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          path: { type: "string" },
        },
        required: ["ok", "path"],
        additionalProperties: false,
      },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        additionalProperties: false,
      },
    },
    notify: {
      schema: {
        type: "object",
        properties: {
          variant: { type: "string", enum: ["info", "success", "warning", "error"] },
          title: { type: "string" },
          message: { type: "string" },
        },
        required: ["variant", "title", "message"],
        additionalProperties: false,
      },
    },
  },
});

export interface McpSandboxActionResult {
  ok: boolean;
  message: string;
  status?: McpSandboxStatusPayload;
}

export function parseActionResult(raw: unknown): McpSandboxActionResult {
  if (!isRecord(raw)) {
    return { ok: false, message: "Invalid RPC response" };
  }
  return {
    ok: raw.ok === true,
    message: typeof raw.message === "string" ? raw.message : "",
    status: isRecord(raw.status) ? (raw.status as unknown as McpSandboxStatusPayload) : undefined,
  };
}

export function formatRpcError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

export function parseListInput(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ];
}

export function formatListInput(items: readonly string[]): string {
  return items.join(", ");
}

export interface OutdatedPluginCandidate {
  id: string;
  packageName: string;
  title: string;
  installedVersion?: string;
  latestVersion?: string;
}

export function getOutdatedPlugins(
  status: Pick<McpSandboxStatusPayload, "selfUpdate" | "companions">,
): OutdatedPluginCandidate[] {
  return [
    ...(status.selfUpdate?.updateAvailable ? [status.selfUpdate] : []),
    ...(status.companions ?? []).filter((c) => Boolean(c.updateAvailable)),
  ];
}
