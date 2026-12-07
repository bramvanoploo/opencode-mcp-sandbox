import { existsSync } from "node:fs";
import { Plugin } from "@opencode/plugin";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";

import {
  cloneProfile,
  getConfigPaths,
  getMandatoryProtectedWritePaths,
  getPresetById,
  loadMcpSandboxConfigDetailed,
  normalizeProfile,
  saveMcpSandboxConfig,
  type McpSandboxConfigFile,
  type PresetId,
  type SrtProfileConfig,
} from "./config.js";
import { clearServerLogs, getServerLogPath, readServerLogs, type SandboxLogKind } from "./logs.js";
import {
  isRecord,
  McpSandboxRpc,
  type McpSandboxStatusPayload,
  type McpServerStatusItem,
} from "./rpc.js";
import {
  getServerProfilePath,
  resolveSrtRunner,
  wrapCommandWithSrt,
  writeServerProfileFile,
  type SrtRunnerInfo,
} from "./srt.js";

interface DiscoveredMcpServer {
  name: string;
  type: "local" | "remote";
  command?: string[];
  url?: string;
  cwd?: string;
  disabled: boolean;
}

export interface McpSandboxPluginDeps {
  env?: NodeJS.ProcessEnv;
  resolveRunner?: (customCommand?: readonly string[]) => SrtRunnerInfo;
}

export function createMcpSandboxPlugin(deps: McpSandboxPluginDeps = {}) {
  return Plugin.define({
    id: "opencode-mcp-sandbox",
    async setup(ctx: PluginContext) {
      const env = deps.env ?? process.env;
      const paths = getConfigPaths(env);
      const mandatoryDenyWrite = getMandatoryProtectedWritePaths(paths);
      const discovered = new Map<string, DiscoveredMcpServer>();
      let rpcRegistration: RpcRegistration<typeof McpSandboxRpc> | undefined;
      let lastGoodConfig: McpSandboxConfigFile | undefined;
      let lastConfigError: string | undefined;

      const loadConfigState = (): {
        config: McpSandboxConfigFile;
        parseError?: string;
        failClosedAllLocal: boolean;
      } => {
        const loaded = loadMcpSandboxConfigDetailed(paths.configPath);
        if (!loaded.parseError) {
          lastGoodConfig = loaded.config;
          lastConfigError = undefined;
          return { config: loaded.config, failClosedAllLocal: false };
        }
        lastConfigError = loaded.parseError;
        if (lastGoodConfig) {
          return {
            config: lastGoodConfig,
            parseError: loaded.parseError,
            failClosedAllLocal: false,
          };
        }
        return {
          config: loaded.config,
          parseError: loaded.parseError,
          failClosedAllLocal: true,
        };
      };

      let cachedRunnerKey: string | undefined;
      let cachedRunner: SrtRunnerInfo | undefined;
      const getRunner = (cfg: McpSandboxConfigFile): SrtRunnerInfo => {
        const key = JSON.stringify(cfg.srtCommand ?? []);
        if (cachedRunner && cachedRunnerKey === key) return cachedRunner;
        cachedRunnerKey = key;
        cachedRunner = (deps.resolveRunner ?? ((custom) => resolveSrtRunner(custom, env)))(
          cfg.srtCommand,
        );
        return cachedRunner;
      };

      let configQueue: Promise<unknown> = Promise.resolve();
      const withConfigLock = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = configQueue.then(fn, fn);
        configQueue = next.catch(() => {});
        return next;
      };

      const requireLocalServer = (name: string): string | undefined => {
        if (!name) return "Missing MCP server name.";
        const info = discovered.get(name);
        if (!info) return `MCP server "${name}" is not configured.`;
        if (info.type === "remote") {
          return `Remote MCP server "${name}" cannot be sandboxed with srt.`;
        }
        return undefined;
      };

      const emitChanged = async () => {
        try {
          await rpcRegistration?.events.emit("changed", {});
        } catch {
          // Ignore event emit errors when no listeners are attached.
        }
      };

      const buildStatus = async (): Promise<McpSandboxStatusPayload> => {
        const { config: cfg } = loadConfigState();
        const runner = getRunner(cfg);

        const runtimeByName = new Map<string, { status: string; error?: string }>();
        try {
          const liveResponse = (await ctx.mcp.list()) as unknown;
          const liveServers = Array.isArray(liveResponse)
            ? liveResponse
            : isRecord(liveResponse) && Array.isArray(liveResponse.data)
              ? liveResponse.data
              : [];
          for (const item of liveServers) {
            if (!isRecord(item) || typeof item.name !== "string") continue;
            const statusObj = isRecord(item.status) ? item.status : undefined;
            const statusStr =
              statusObj && typeof statusObj.status === "string" ? statusObj.status : "unknown";
            const errorStr =
              statusObj && typeof statusObj.error === "string" ? statusObj.error : undefined;
            runtimeByName.set(item.name, { status: statusStr, error: errorStr });
          }
        } catch {
          // Ignore runtime list errors during startup/teardown.
        }

        const servers: McpServerStatusItem[] = [];

        for (const name of [...discovered.keys()].sort((a, b) => a.localeCompare(b))) {
          const info = discovered.get(name)!;
          const entry = cfg.servers[name];
          const type = info.type;
          const sandboxable = type === "local";
          const sandboxEnabled = sandboxable && entry?.enabled === true;
          const runtime = runtimeByName.get(name);
          const profile = entry ? cloneProfile(entry.config) : cloneProfile(cfg.template);

          servers.push({
            name,
            type,
            sandboxable,
            sandboxEnabled,
            hasCustomConfig: Boolean(entry),
            ...(info?.command ? { command: [...info.command] } : {}),
            ...(info?.url ? { url: info.url } : {}),
            ...(info?.cwd ? { cwd: info.cwd } : {}),
            disabled: info?.disabled ?? false,
            runtimeStatus: runtime?.status ?? (info?.disabled ? "disabled" : "unknown"),
            ...(runtime?.error ? { runtimeError: runtime.error } : {}),
            ...(sandboxable
              ? { profilePath: getServerProfilePath(paths.profilesDir, name) }
              : {}),
            config: profile,
          });
        }

        const localServers = servers.filter((s) => s.sandboxable);
        const sandboxedCount = localServers.filter((s) => s.sandboxEnabled).length;
        const remoteCount = servers.length - localServers.length;

        return {
          srtAvailable: runner.available,
          srtSource: runner.source,
          srtCommand: [...runner.command],
          configPath: paths.configPath,
          profilesDir: paths.profilesDir,
          ...(lastConfigError ? { configError: lastConfigError } : {}),
          showBubble: cfg.showBubble !== false,
          showHeaderButton: cfg.showHeaderButton !== false,
          template: cloneProfile(cfg.template),
          servers,
          localCount: localServers.length,
          sandboxedCount,
          remoteCount,
        };
      };

      const reloadAndBuildResult = async (message: string, ok = true) => {
        if (ok) {
          await ctx.mcp.reload();
        }
        const status = await buildStatus();
        await emitChanged();
        return { ok, message, status };
      };

      const updateUiPreference = (
        key: "showBubble" | "showHeaderButton",
        rawInput: unknown,
        label: string,
      ) =>
        withConfigLock(async () => {
          const input = isRecord(rawInput) ? rawInput : {};
          const { config: cfg, parseError } = loadConfigState();
          if (parseError) {
            const status = await buildStatus();
            return { ok: false, message: parseError, status };
          }
          const show = input.show !== false;
          cfg[key] = show;
          saveMcpSandboxConfig(paths.configPath, cfg);
          const status = await buildStatus();
          await emitChanged();
          return {
            ok: true,
            message: `${label} ${show ? "shown" : "hidden"}.`,
            status,
          };
        });

      const transformRegistration = await ctx.mcp.transform((editor) => {
        const { config: cfg, failClosedAllLocal } = loadConfigState();
        const runner = getRunner(cfg);

        discovered.clear();
        for (const [name, serverCfg] of editor.list()) {
          if (serverCfg.type === "remote") {
            discovered.set(name, {
              name,
              type: "remote",
              url: serverCfg.url,
              disabled: serverCfg.disabled === true,
            });
            continue;
          }

          discovered.set(name, {
            name,
            type: "local",
            command: [...serverCfg.command],
            ...(serverCfg.cwd ? { cwd: serverCfg.cwd } : {}),
            disabled: serverCfg.disabled === true,
          });

          if (failClosedAllLocal) {
            editor.update(name, (draft) => {
              if (draft.type === "local") {
                draft.disabled = true;
              }
            });
            continue;
          }

          const entry = cfg.servers[name];
          if (!entry?.enabled || serverCfg.disabled === true) {
            continue;
          }

          if (!runner.available) {
            // Fail closed: never allow a sandboxed local MCP server to run unsandboxed.
            editor.update(name, (draft) => {
              if (draft.type === "local") {
                draft.disabled = true;
              }
            });
            continue;
          }

          const profilePath = writeServerProfileFile(
            paths.profilesDir,
            name,
            entry.config,
            mandatoryDenyWrite,
          );
          const logPath = getServerLogPath(paths.logsDir, name);
          editor.update(name, (draft) => {
            if (draft.type !== "local") return;
            draft.command = wrapCommandWithSrt(draft.command, runner.command, profilePath, {
              logPath,
              env,
              serverName: name,
            });
          });
        }
      });

      rpcRegistration = await ctx.rpc.register(McpSandboxRpc, {
        async status() {
          return buildStatus();
        },

        toggleServer(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const name = typeof input.name === "string" ? input.name : "";
            const err = requireLocalServer(name);
            if (err) {
              return reloadAndBuildResult(err, false);
            }

            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enabled === "boolean" ? input.enabled : !(existing?.enabled === true);
            const profile = existing ? cloneProfile(existing.config) : cloneProfile(cfg.template);

            cfg.servers[name] = {
              enabled: nextEnabled,
              config: profile,
            };

            if (nextEnabled) {
              writeServerProfileFile(paths.profilesDir, name, profile, mandatoryDenyWrite);
            }
            saveMcpSandboxConfig(paths.configPath, cfg);

            return reloadAndBuildResult(
              `${nextEnabled ? "Enabled" : "Disabled"} srt sandbox for "${name}".`,
            );
          });
        },

        enableAllLocal() {
          return withConfigLock(async () => {
            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }
            const runner = getRunner(cfg);
            if (!runner.available) {
              return reloadAndBuildResult(
                "srt CLI is unavailable. Install @bramvanoploo/sandbox-runtime or add srt to PATH.",
                false,
              );
            }

            let enabledCount = 0;
            let skippedRemote = 0;
            for (const [name, info] of discovered.entries()) {
              if (info.type === "remote") {
                skippedRemote++;
                continue;
              }
              const existing = cfg.servers[name];
              const profile = existing ? cloneProfile(existing.config) : cloneProfile(cfg.template);
              cfg.servers[name] = { enabled: true, config: profile };
              writeServerProfileFile(paths.profilesDir, name, profile, mandatoryDenyWrite);
              enabledCount++;
            }

            saveMcpSandboxConfig(paths.configPath, cfg);
            const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
            return reloadAndBuildResult(
              `Enabled srt sandbox for ${enabledCount} local MCP server(s)${remoteNote}.`,
            );
          });
        },

        disableAllLocal() {
          return withConfigLock(async () => {
            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }
            let disabledCount = 0;
            for (const [name, entry] of Object.entries(cfg.servers)) {
              if (discovered.get(name)?.type === "remote") continue;
              if (entry.enabled) {
                entry.enabled = false;
                disabledCount++;
              }
            }
            saveMcpSandboxConfig(paths.configPath, cfg);
            return reloadAndBuildResult(
              `Disabled srt sandbox for ${disabledCount} local MCP server(s).`,
            );
          });
        },

        applyTemplateToServer(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const name = typeof input.name === "string" ? input.name : "";
            const err = requireLocalServer(name);
            if (err) {
              return reloadAndBuildResult(err, false);
            }

            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enable === "boolean" ? input.enable : (existing?.enabled ?? true);
            const profile = cloneProfile(cfg.template);
            cfg.servers[name] = {
              enabled: nextEnabled,
              config: profile,
            };

            if (nextEnabled) {
              writeServerProfileFile(paths.profilesDir, name, profile, mandatoryDenyWrite);
            }
            saveMcpSandboxConfig(paths.configPath, cfg);

            return reloadAndBuildResult(
              `Applied template to "${name}"${nextEnabled ? " and enabled sandbox" : ""}.`,
            );
          });
        },

        applyTemplateToAll(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }

            let count = 0;
            let skippedRemote = 0;

            for (const [name, info] of discovered.entries()) {
              if (info.type === "remote") {
                skippedRemote++;
                continue;
              }
              const existing = cfg.servers[name];
              const nextEnabled =
                typeof input.enable === "boolean" ? input.enable : (existing?.enabled ?? true);
              const profile = cloneProfile(cfg.template);
              cfg.servers[name] = {
                enabled: nextEnabled,
                config: profile,
              };
              if (nextEnabled) {
                writeServerProfileFile(paths.profilesDir, name, profile, mandatoryDenyWrite);
              }
              count++;
            }

            saveMcpSandboxConfig(paths.configPath, cfg);
            const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
            return reloadAndBuildResult(
              `Applied template to ${count} local MCP server(s)${remoteNote}.`,
            );
          });
        },

        updateTemplate(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              const status = await buildStatus();
              return { ok: false, message: parseError, status };
            }
            cfg.template = normalizeProfile(input.template, cfg.template);
            saveMcpSandboxConfig(paths.configPath, cfg);
            const status = await buildStatus();
            await emitChanged();
            return {
              ok: true,
              message: "Saved default MCP sandbox template.",
              status,
            };
          });
        },

        setShowBubble(rawInput) {
          return updateUiPreference("showBubble", rawInput, "Prompt bubble");
        },

        setShowHeaderButton(rawInput) {
          return updateUiPreference("showHeaderButton", rawInput, "Header toggle button");
        },

        applyPresetToTemplate(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const presetId = typeof input.presetId === "string" ? input.presetId : "";
            const preset = getPresetById(presetId as PresetId);
            if (!preset) {
              const status = await buildStatus();
              return {
                ok: false,
                message: `Unknown preset "${presetId}".`,
                status,
              };
            }
            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              const status = await buildStatus();
              return { ok: false, message: parseError, status };
            }
            cfg.template = preset;
            saveMcpSandboxConfig(paths.configPath, cfg);
            const status = await buildStatus();
            await emitChanged();
            return {
              ok: true,
              message: `Loaded "${presetId}" preset into default template.`,
              status,
            };
          });
        },

        updateServerConfig(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const name = typeof input.name === "string" ? input.name : "";
            const err = requireLocalServer(name);
            if (err) {
              return reloadAndBuildResult(err, false);
            }

            const { config: cfg, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enabled === "boolean" ? input.enabled : (existing?.enabled ?? true);
            const nextProfile = normalizeProfile(input.config, cfg.template);

            cfg.servers[name] = {
              enabled: nextEnabled,
              config: nextProfile,
            };
            if (nextEnabled) {
              writeServerProfileFile(paths.profilesDir, name, nextProfile, mandatoryDenyWrite);
            }
            saveMcpSandboxConfig(paths.configPath, cfg);

            return reloadAndBuildResult(`Updated sandbox configuration for "${name}".`);
          });
        },

        async reloadMcps() {
          return reloadAndBuildResult("Reloaded MCP servers.");
        },

        async getServerLogs(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const name = typeof input.name === "string" ? input.name : "";
          const filter =
            input.filter === "allowed" || input.filter === "blocked" || input.filter === "info"
              ? (input.filter as SandboxLogKind)
              : "all";
          const limit = typeof input.limit === "number" ? input.limit : 200;

          if (requireLocalServer(name)) {
            return {
              ok: false,
              logPath: "",
              sizeBytes: 0,
              allowedCount: 0,
              blockedCount: 0,
              entries: [],
            };
          }

          const result = readServerLogs(paths.logsDir, name, { filter, limit });
          return {
            ok: true,
            ...result,
          };
        },

        async clearServerLogs(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const name = typeof input.name === "string" ? input.name : "";
          const err = requireLocalServer(name);
          if (err) {
            return { ok: false, message: err };
          }
          clearServerLogs(paths.logsDir, name);
          return { ok: true, message: `Cleared sandbox logs for "${name}".` };
        },

        ensureConfigFile() {
          return withConfigLock(async () => {
            const { config, parseError } = loadConfigState();
            if (parseError) {
              return { ok: false, path: paths.configPath };
            }
            if (!existsSync(paths.configPath)) {
              saveMcpSandboxConfig(paths.configPath, config);
            }
            return { ok: true, path: paths.configPath };
          });
        },
      });

      return async () => {
        await rpcRegistration?.dispose();
        await transformRegistration.dispose();
      };
    },
  });
}
