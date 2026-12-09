import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";

import {
  createPluginUpdateTracker,
  detectCompanionPlugins,
  installCompanionPlugins,
  isTriadPluginId,
  UPDATE_CHECK_INTERVAL_MS,
  type CompanionPluginId,
  type LoadedPluginInfo,
} from "./companions.js";
import {
  cloneProfile,
  getConfigPaths,
  getMandatoryProtectedWritePaths,
  getPresetById,
  isSafeObjectKey,
  isServerBlocked,
  loadMergedMcpSandboxConfig,
  normalizeProfile,
  resetMcpSandboxProjectOverrides,
  saveMcpSandboxConfig,
  saveMcpSandboxProjectOverrides,
  serverMatchesTarget,
  type McpSandboxConfigFile,
  type PresetId,
  type SrtProfileConfig,
} from "./config.js";
import {
  getMcpServerOpenCodeScopes,
  getOpenCodeConfigCandidates,
  removeMcpServerFromOpenCodeConfigs,
} from "./opencode-config.js";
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
  installPlugin?: (packageName: string) => Promise<void>;
  updatePlugin?: (packageName: string) => Promise<void>;
  fetchLatestVersion?: (packageName: string) => Promise<string | undefined>;
}

export function createMcpSandboxPlugin(deps: McpSandboxPluginDeps = {}) {
  return Plugin.define({
    id: "opencode-mcp-sandbox",
    async setup(ctx: PluginContext) {
      const env = deps.env ?? process.env;
      const projectDir = ctx.location?.directory || process.cwd();
      const paths = getConfigPaths(env, projectDir);
      // Per-project profile dir: two projects sandboxing the same server name
      // must not overwrite each other's srt profile.
      const projectProfilesDir = join(
        paths.profilesDir,
        createHash("sha256").update(projectDir).digest("hex").slice(0, 12),
      );
      const mandatoryDenyWrite = getMandatoryProtectedWritePaths(paths);
      const discovered = new Map<string, DiscoveredMcpServer>();
      let rpcRegistration: RpcRegistration<typeof McpSandboxRpc> | undefined;
      let lastGoodConfig: McpSandboxConfigFile | undefined;
      let lastConfigError: string | undefined;

      const loadConfigState = (): {
        config: McpSandboxConfigFile;
        globalConfig: McpSandboxConfigFile;
        projectOverrideKeys: string[];
        parseError?: string;
        failClosedAllLocal: boolean;
      } => {
        const loaded = loadMergedMcpSandboxConfig(paths.configPath, paths.projectConfigPath);
        if (!loaded.parseError) {
          lastGoodConfig = loaded.config;
          lastConfigError = undefined;
          return {
            config: loaded.config,
            globalConfig: loaded.globalConfig,
            projectOverrideKeys: loaded.projectOverrideKeys,
            failClosedAllLocal: false,
          };
        }
        lastConfigError = loaded.parseError;
        if (lastGoodConfig) {
          return {
            config: lastGoodConfig,
            globalConfig: loaded.globalConfig,
            projectOverrideKeys: loaded.projectOverrideKeys,
            parseError: loaded.parseError,
            failClosedAllLocal: false,
          };
        }
        return {
          config: loaded.config,
          globalConfig: loaded.globalConfig,
          projectOverrideKeys: loaded.projectOverrideKeys,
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

      const SRT_UNAVAILABLE_MSG =
        "srt CLI is unavailable. Install @bramvanoploo/sandbox-runtime or add srt to PATH.";

      const readServerInput = (raw: unknown) => {
        const input = isRecord(raw) ? raw : {};
        return { input, name: typeof input.name === "string" ? input.name : "" };
      };

      // scope = which config file to write (global mcp-sandbox.json vs per-project overrides).
      const readScope = (rawInput: unknown): "global" | "project" =>
        isRecord(rawInput) && rawInput.scope === "project" ? "project" : "global";

      // target = which servers an operation applies to (all, global-defined, or project-overridden).
      const readTarget = (rawInput: unknown): "all" | "global" | "project" =>
        isRecord(rawInput) && (rawInput.target === "global" || rawInput.target === "project")
          ? rawInput.target
          : "all";

      const makeTargetMatcher = (
        target: "all" | "global" | "project",
        projectOverrideKeys: readonly string[],
      ) => {
        if (target === "all") return (_name: string) => true;
        // Computed once per operation, not per server.
        const serverScopes = getMcpServerOpenCodeScopes(paths.configDir, projectDir, env);
        return (name: string) =>
          serverMatchesTarget(
            serverScopes.get(name),
            projectOverrideKeys.includes(`servers.${name}`),
            target,
          );
      };

      const saveScopedConfig = (
        scope: "global" | "project",
        cfg: McpSandboxConfigFile,
        globalConfig: McpSandboxConfigFile,
      ): void => {
        if (scope === "project" && paths.projectConfigPath) {
          saveMcpSandboxProjectOverrides(paths.projectConfigPath, cfg, globalConfig);
        } else {
          saveMcpSandboxConfig(paths.configPath, cfg);
        }
      };

      const mutateServers = (
        fn: (
          cfg: McpSandboxConfigFile,
          runner: SrtRunnerInfo,
          meta: {
            scope: "global" | "project";
            globalConfig: McpSandboxConfigFile;
            projectOverrideKeys: readonly string[];
          },
        ) => string | { ok: false; message: string },
        scope: "global" | "project" = "global",
      ) =>
        withConfigLock(async () => {
          const { config: mergedCfg, globalConfig, projectOverrideKeys, parseError } = loadConfigState();
          if (parseError) {
            return reloadAndBuildResult(parseError, false);
          }
          const targetCfg =
            scope === "project" && paths.projectConfigPath ? mergedCfg : globalConfig;
          const result = fn(targetCfg, getRunner(targetCfg), { scope, globalConfig, projectOverrideKeys });
          if (typeof result !== "string") {
            return reloadAndBuildResult(result.message, false);
          }
          saveScopedConfig(scope, targetCfg, globalConfig);
          return reloadAndBuildResult(result);
        });

      const requireLocalServer = (name: string): string | undefined => {
        if (!name) return "Missing MCP server name.";
        const info = discovered.get(name);
        if (!info) return `MCP server "${name}" is not configured.`;
        if (info.type === "remote") {
          return `Remote MCP server "${name}" cannot be sandboxed with srt.`;
        }
        return undefined;
      };

      const writeServerEntry = (
        cfg: McpSandboxConfigFile,
        name: string,
        enabled: boolean,
        profile: SrtProfileConfig,
      ) => {
        const existing = cfg.servers[name];
        cfg.servers[name] = {
          enabled,
          ...(typeof existing?.blocked === "boolean" ? { blocked: existing.blocked } : {}),
          config: profile,
        };
        if (enabled) {
          writeServerProfileFile(projectProfilesDir, name, profile, mandatoryDenyWrite);
        }
      };

      const setServerBlocked = (cfg: McpSandboxConfigFile, name: string, blocked: boolean): void => {
        const existing = cfg.servers[name];
        cfg.servers[name] = {
          enabled: existing?.enabled ?? false,
          blocked,
          config: existing ? cloneProfile(existing.config) : cloneProfile(cfg.template),
        };
      };

      const setServersBlocked = (
        cfg: McpSandboxConfigFile,
        options: {
          scope: "all" | "remote";
          blocked: boolean;
          preserveEnabled?: boolean;
        },
      ): number => {
        cfg.blockRemoteByDefault = options.blocked;
        if (options.scope === "all") {
          cfg.blockAllByDefault = options.blocked;
        }
        let count = 0;
        for (const [name, info] of discovered.entries()) {
          if (options.scope === "remote" && info.type !== "remote") continue;
          const existing = cfg.servers[name];
          if (options.blocked) {
            cfg.servers[name] = {
              enabled: options.preserveEnabled ? (existing?.enabled ?? false) : false,
              blocked: true,
              config: existing ? cloneProfile(existing.config) : cloneProfile(cfg.template),
            };
          } else if (existing) {
            existing.blocked = false;
          } else if (cfg.blockAllByDefault) {
            cfg.servers[name] = {
              enabled: false,
              blocked: false,
              config: cloneProfile(cfg.template),
            };
          }
          count++;
        }
        return count;
      };

      const emitChanged = async () => {
        try {
          await rpcRegistration?.events.emit("changed", {});
        } catch {
          // Ignore event emit errors when no listeners are attached.
        }
      };

      const getLoadedPlugins = async (): Promise<ReadonlyArray<LoadedPluginInfo>> => {
        try {
          const pluginApi = (ctx as unknown as {
            plugin?: { list?: () => Promise<{ data?: ReadonlyArray<LoadedPluginInfo> }> };
          }).plugin;
          const listed = await pluginApi?.list?.();
          return Array.isArray(listed?.data) ? listed.data : [];
        } catch {
          return [];
        }
      };

      const getCompanionStatuses = async (loadedPlugins?: ReadonlyArray<LoadedPluginInfo>) => {
        const plugins = loadedPlugins ?? (await getLoadedPlugins());
        return detectCompanionPlugins(
          plugins,
          getOpenCodeConfigCandidates(paths.configDir, projectDir, env),
        );
      };

      const updateTracker = createPluginUpdateTracker("opencode-mcp-sandbox", {
        env,
        fetchLatestVersion: deps.fetchLatestVersion,
        updatePlugin: deps.updatePlugin,
      });

      const runSilentUpdateCheck = () => {
        void getLoadedPlugins()
          .then((plugins) => updateTracker.checkAll(plugins))
          .catch(() => {});
      };
      runSilentUpdateCheck();
      const updateTimer = setInterval(runSilentUpdateCheck, UPDATE_CHECK_INTERVAL_MS);
      updateTimer.unref?.();

      const buildStatus = async (): Promise<McpSandboxStatusPayload> => {
        const { config: cfg, globalConfig, projectOverrideKeys } = loadConfigState();
        const serverScopes = getMcpServerOpenCodeScopes(paths.configDir, projectDir, env);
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
          const blocked = isServerBlocked(cfg, name, type);
          const sandboxable = type === "local";
          const sandboxEnabled = !blocked && sandboxable && entry?.enabled === true;
          const runtime = runtimeByName.get(name);
          const profile = entry ? cloneProfile(entry.config) : cloneProfile(cfg.template);

          servers.push({
            name,
            type,
            sandboxable,
            sandboxEnabled,
            blocked,
            hasCustomConfig: Boolean(entry),
            ...(info?.command ? { command: [...info.command] } : {}),
            ...(info?.url ? { url: info.url } : {}),
            ...(info?.cwd ? { cwd: info.cwd } : {}),
            disabled: info?.disabled ?? false,
            runtimeStatus: blocked
              ? "blocked"
              : (runtime?.status ?? (info?.disabled ? "disabled" : "unknown")),
            ...(runtime?.error ? { runtimeError: runtime.error } : {}),
            ...(sandboxable
              ? { profilePath: getServerProfilePath(projectProfilesDir, name) }
              : {}),
            ...(serverScopes.get(name) ? { definedIn: serverScopes.get(name) } : {}),
            config: profile,
          });
        }

        const localServers = servers.filter((s) => s.sandboxable);
        const sandboxedCount = localServers.filter((s) => s.sandboxEnabled).length;
        const remoteCount = servers.length - localServers.length;
        const blockedCount = servers.filter((s) => s.blocked).length;

        const loadedPlugins = await getLoadedPlugins();

        return {
          srtAvailable: runner.available,
          srtSource: runner.source,
          srtCommand: [...runner.command],
          configPath: paths.configPath,
          ...(paths.projectConfigPath
            ? {
                projectConfigPath: paths.projectConfigPath,
                projectConfigExists: existsSync(paths.projectConfigPath),
              }
            : {}),
          projectProfilesDir: projectProfilesDir,
          ...(lastConfigError ? { configError: lastConfigError } : {}),
          showBubble: cfg.showBubble !== false,
          showHeaderButton: cfg.showHeaderButton !== false,
          loadProjectConfig: globalConfig.loadProjectConfig === true,
          blockRemoteByDefault: cfg.blockRemoteByDefault === true,
          blockAllByDefault: cfg.blockAllByDefault === true,
          projectOverrideKeys,
          globalConfig: {
            showBubble: globalConfig.showBubble !== false,
            showHeaderButton: globalConfig.showHeaderButton !== false,
            loadProjectConfig: globalConfig.loadProjectConfig === true,
            blockRemoteByDefault: globalConfig.blockRemoteByDefault === true,
            blockAllByDefault: globalConfig.blockAllByDefault === true,
            template: cloneProfile(globalConfig.template),
          },
          template: cloneProfile(cfg.template),
          servers,
          localCount: localServers.length,
          sandboxedCount,
          remoteCount,
          blockedCount,
          companions: updateTracker.enrichCompanions(
            await getCompanionStatuses(loadedPlugins),
            loadedPlugins,
          ),
          selfUpdate: updateTracker.getSelfStatus(loadedPlugins),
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
          const scope = readScope(rawInput);
          const { config: mergedCfg, globalConfig, parseError } = loadConfigState();
          if (parseError) {
            const status = await buildStatus();
            return { ok: false, message: parseError, status };
          }
          const show = input.show !== false;
          const targetCfg = scope === "project" && paths.projectConfigPath ? mergedCfg : globalConfig;
          targetCfg[key] = show;
          saveScopedConfig(scope, targetCfg, globalConfig);
          const status = await buildStatus();
          await emitChanged();
          return {
            ok: true,
            message: `${label} ${show ? "shown" : "hidden"}${scope === "project" ? " for this project" : ""}.`,
            status,
          };
        });

      const discoveredKeys = () => [...discovered.keys()].sort().join("\0");

      const transformRegistration = await ctx.mcp.transform((editor) => {
        const { config: cfg, failClosedAllLocal } = loadConfigState();
        const runner = getRunner(cfg);

        const prevKeys = discoveredKeys();
        discovered.clear();
        for (const [name, serverCfg] of editor.list()) {
          if (serverCfg.type === "remote") {
            discovered.set(name, {
              name,
              type: "remote",
              url: serverCfg.url,
              disabled: serverCfg.disabled === true,
            });
            if (isServerBlocked(cfg, name, "remote")) {
              editor.remove(name);
            }
            continue;
          }

          discovered.set(name, {
            name,
            type: "local",
            command: [...serverCfg.command],
            ...(serverCfg.cwd ? { cwd: serverCfg.cwd } : {}),
            disabled: serverCfg.disabled === true,
          });

          if (isServerBlocked(cfg, name, "local")) {
            editor.remove(name);
            continue;
          }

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
            projectProfilesDir,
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
        if (discoveredKeys() !== prevKeys) {
          queueMicrotask(() => void emitChanged());
        }
      });

      const matchBlockedServerForTool = (
        toolName: string,
        cfg: McpSandboxConfigFile,
        failClosedAllLocal: boolean,
      ): string | undefined => {
        const candidates = new Map<string, "local" | "remote">();
        for (const [name, info] of discovered.entries()) {
          candidates.set(name, info.type);
        }
        for (const name of Object.keys(cfg.servers)) {
          if (!candidates.has(name)) {
            candidates.set(name, cfg.blockRemoteByDefault ? "remote" : "local");
          }
        }
        const sortedNames = [...candidates.keys()].sort((a, b) => b.length - a.length);
        for (const serverName of sortedNames) {
          const prefixes = [
            serverName,
            serverName.replace(/[^a-zA-Z0-9_-]/g, "_"),
            serverName.replace(/[^a-zA-Z0-9]/g, "_"),
          ];
          const matched = prefixes.some(
            (prefix) =>
              prefix.length > 0 &&
              (toolName === prefix ||
                toolName.startsWith(`${prefix}_`) ||
                toolName.startsWith(`mcp_${prefix}_`)),
          );
          if (!matched) continue;
          const serverType = candidates.get(serverName)!;
          if ((failClosedAllLocal && serverType === "local") || isServerBlocked(cfg, serverName, serverType)) {
            return serverName;
          }
          return undefined;
        }
        return undefined;
      };

      const assertToolNotBlocked = (
        toolName: string,
        input: unknown,
        cfg: McpSandboxConfigFile,
        failClosedAllLocal: boolean,
        depth = 0,
      ): void => {
        const blockedServer = matchBlockedServerForTool(toolName, cfg, failClosedAllLocal);
        if (blockedServer) {
          throw new Error(
            `Tool "${toolName}" is blocked because MCP server "${blockedServer}" is blocked by opencode-mcp-sandbox.`,
          );
        }
        if (toolName === "batch" && depth < 5 && isRecord(input) && Array.isArray(input.tool_calls)) {
          for (const call of input.tool_calls) {
            if (isRecord(call) && typeof call.tool === "string") {
              assertToolNotBlocked(
                call.tool,
                call.parameters ?? call.input,
                cfg,
                failClosedAllLocal,
                depth + 1,
              );
            }
          }
        }
      };

      const toolHookRegistration = await ctx.tool?.hook?.("execute.before", async (event) => {
        const { config: cfg, failClosedAllLocal } = loadConfigState();
        assertToolNotBlocked(event.tool, event.input, cfg, failClosedAllLocal);
      });

      rpcRegistration = await ctx.rpc.register(McpSandboxRpc, {
        async status() {
          return buildStatus();
        },

        toggleServer(rawInput) {
          const { input, name } = readServerInput(rawInput);
          return mutateServers((cfg, runner, meta) => {
            const err = requireLocalServer(name);
            if (err) return { ok: false, message: err };

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enabled === "boolean" ? input.enabled : !(existing?.enabled === true);
            if (nextEnabled && !runner.available) {
              return { ok: false, message: SRT_UNAVAILABLE_MSG };
            }
            if (
              meta.scope === "project" &&
              !nextEnabled &&
              meta.globalConfig.servers[name]?.enabled === true
            ) {
              return {
                ok: false,
                message: `Global settings keep "${name}" sandboxed — project overrides can only add stricter rules.`,
              };
            }
            const profile = existing ? cloneProfile(existing.config) : cloneProfile(cfg.template);

            writeServerEntry(cfg, name, nextEnabled, profile);
            return `${nextEnabled ? "Enabled" : "Disabled"} srt sandbox for "${name}".`;
          }, readScope(rawInput));
        },

        enableAllLocal(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (!runner.available) {
              return { ok: false, message: SRT_UNAVAILABLE_MSG };
            }

            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let enabledCount = 0;
            let skippedRemote = 0;
            for (const [name, info] of discovered.entries()) {
              if (!matchesTarget(name)) continue;
              if (info.type === "remote") {
                skippedRemote++;
                continue;
              }
              const existing = cfg.servers[name];
              const profile = existing ? cloneProfile(existing.config) : cloneProfile(cfg.template);
              writeServerEntry(cfg, name, true, profile);
              enabledCount++;
            }

            const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
            return `Enabled srt sandbox for ${enabledCount} local MCP server(s)${remoteNote}.`;
          }, readScope(rawInput));
        },

        disableAllLocal(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let disabledCount = 0;
            let globalKept = 0;
            for (const [name, entry] of Object.entries(cfg.servers)) {
              if (!matchesTarget(name)) continue;
              if (discovered.get(name)?.type === "remote") continue;
              if (!entry.enabled) continue;
              if (meta.scope === "project" && meta.globalConfig.servers[name]?.enabled === true) {
                globalKept++;
                continue;
              }
              entry.enabled = false;
              disabledCount++;
            }
            const keptNote = globalKept > 0 ? ` (${globalKept} still sandboxed by global settings)` : "";
            return `Disabled srt sandbox for ${disabledCount} local MCP server(s)${keptNote}.`;
          }, readScope(rawInput));
        },

        applyTemplateToServer(rawInput) {
          const { input, name } = readServerInput(rawInput);
          return mutateServers((cfg, runner) => {
            const err = requireLocalServer(name);
            if (err) return { ok: false, message: err };

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enable === "boolean" ? input.enable : (existing?.enabled ?? false);
            if (nextEnabled && !runner.available) {
              return { ok: false, message: SRT_UNAVAILABLE_MSG };
            }
            const profile = cloneProfile(cfg.template);
            writeServerEntry(cfg, name, nextEnabled, profile);
            return `Applied template to "${name}"${nextEnabled ? " and enabled sandbox" : ""}.`;
          }, readScope(rawInput));
        },

        applyTemplateToAll(rawInput) {
          const { input } = readServerInput(rawInput);
          const scope = readScope(rawInput);
          const target = readTarget(rawInput);
          const effectiveTarget = target !== "all" ? target : scope === "project" ? "project" : "all";
          return mutateServers((cfg, runner, meta) => {
            const matchesTarget = makeTargetMatcher(effectiveTarget, meta.projectOverrideKeys);
            const updates: Array<{ name: string; enabled: boolean; profile: SrtProfileConfig }> = [];
            let skippedRemote = 0;

            for (const [name, info] of discovered.entries()) {
              if (!matchesTarget(name)) continue;
              if (info.type === "remote") {
                skippedRemote++;
                continue;
              }
              const existing = cfg.servers[name];
              const nextEnabled =
                typeof input.enable === "boolean" ? input.enable : (existing?.enabled ?? false);
              if (nextEnabled && !runner.available) {
                return { ok: false, message: SRT_UNAVAILABLE_MSG };
              }
              updates.push({
                name,
                enabled: nextEnabled,
                profile: cloneProfile(cfg.template),
              });
            }

            for (const { name, enabled, profile } of updates) {
              writeServerEntry(cfg, name, enabled, profile);
            }

            const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
            return `Applied template to ${updates.length} local MCP server(s)${remoteNote}.`;
          }, readScope(rawInput));
        },

        updateTemplate(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const scope = readScope(rawInput);
            const { config: mergedCfg, globalConfig, parseError } = loadConfigState();
            if (parseError) {
              const status = await buildStatus();
              return { ok: false, message: parseError, status };
            }
            const targetCfg = scope === "project" && paths.projectConfigPath ? mergedCfg : globalConfig;
            targetCfg.template = normalizeProfile(input.template, targetCfg.template);
            saveScopedConfig(scope, targetCfg, globalConfig);
            const status = await buildStatus();
            await emitChanged();
            return {
              ok: true,
              message: `Saved ${scope === "project" ? "project " : "default "}MCP sandbox template.`,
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

        setLoadProjectConfig(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const { globalConfig, parseError } = loadConfigState();
            if (parseError) {
              const status = await buildStatus();
              return { ok: false, message: parseError, status };
            }
            const enabled = input.enabled === true;
            globalConfig.loadProjectConfig = enabled;
            saveMcpSandboxConfig(paths.configPath, globalConfig);
            return reloadAndBuildResult(
              `Per-project mcp-sandbox.json ${enabled ? "enabled" : "disabled"}.`,
            );
          });
        },

        resetProjectOverrides(rawInput) {
          return withConfigLock(async () => {
            if (!paths.projectConfigPath) {
              return reloadAndBuildResult("No project config path available.", false);
            }
            const input = isRecord(rawInput) ? rawInput : {};
            const resetKeys = Array.isArray(input.resetKeys)
              ? input.resetKeys.filter((k): k is string => typeof k === "string")
              : undefined;
            if (!resetKeys || resetKeys.length === 0) {
              resetMcpSandboxProjectOverrides(paths.projectConfigPath);
              return reloadAndBuildResult("Reset all project MCP Sandbox overrides to global defaults.");
            }
            resetMcpSandboxProjectOverrides(paths.projectConfigPath, resetKeys);
            return reloadAndBuildResult("Reset project MCP Sandbox settings to global defaults.");
          });
        },

        blockServer(rawInput) {
          const { input, name } = readServerInput(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (!name || !isSafeObjectKey(name)) {
              return { ok: false, message: "Missing or invalid MCP server name." };
            }
            const info = discovered.get(name);
            if (!info) {
              return { ok: false, message: `MCP server "${name}" is not configured.` };
            }
            const currentlyBlocked = isServerBlocked(cfg, name, info.type);
            const nextBlocked =
              typeof input.blocked === "boolean" ? input.blocked : !currentlyBlocked;
            if (
              meta.scope === "project" &&
              !nextBlocked &&
              meta.globalConfig.servers[name]?.blocked === true
            ) {
              return {
                ok: false,
                message: `Global settings keep "${name}" blocked — project overrides can only add stricter rules.`,
              };
            }
            setServerBlocked(cfg, name, nextBlocked);
            return `${nextBlocked ? "Blocked" : "Unblocked"} MCP server "${name}".`;
          }, readScope(rawInput));
        },

        blockAllRemote(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (target === "all") {
              const count = setServersBlocked(cfg, { scope: "remote", blocked: true });
              return `Blocked ${count} remote MCP server(s) and enabled default remote blocking.`;
            }
            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let count = 0;
            for (const [name, info] of discovered.entries()) {
              if (info.type !== "remote") continue;
              if (!matchesTarget(name)) continue;
              setServerBlocked(cfg, name, true);
              count++;
            }
            return `Blocked ${count} ${target} remote MCP server(s).`;
          }, readScope(rawInput));
        },

        unblockAllRemote(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (target === "all") {
              const count = setServersBlocked(cfg, { scope: "remote", blocked: false });
              return `Unblocked ${count} remote MCP server(s).`;
            }
            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let count = 0;
            let globalKept = 0;
            for (const [name, info] of discovered.entries()) {
              if (info.type !== "remote") continue;
              if (!matchesTarget(name)) continue;
              if (meta.scope === "project" && meta.globalConfig.servers[name]?.blocked === true) {
                globalKept++;
                continue;
              }
              setServerBlocked(cfg, name, false);
              count++;
            }
            const keptNote = globalKept > 0 ? ` (${globalKept} still blocked by global settings)` : "";
            return `Unblocked ${count} ${target} remote MCP server(s)${keptNote}.`;
          }, readScope(rawInput));
        },

        blockAll(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (target === "all") {
              const count = setServersBlocked(cfg, {
                scope: "all",
                blocked: true,
                preserveEnabled: true,
              });
              return `Blocked all ${count} MCP server(s).`;
            }
            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let count = 0;
            for (const [name] of discovered.entries()) {
              if (!matchesTarget(name)) continue;
              setServerBlocked(cfg, name, true);
              count++;
            }
            return `Blocked ${count} ${target} MCP server(s).`;
          }, readScope(rawInput));
        },

        unblockAll(rawInput) {
          const target = readTarget(rawInput);
          return mutateServers((cfg, runner, meta) => {
            if (target === "all") {
              const count = setServersBlocked(cfg, { scope: "all", blocked: false });
              return `Unblocked all ${count} MCP server(s).`;
            }
            const matchesTarget = makeTargetMatcher(target, meta.projectOverrideKeys);
            let count = 0;
            let globalKept = 0;
            for (const [name] of discovered.entries()) {
              if (!matchesTarget(name)) continue;
              if (meta.scope === "project" && meta.globalConfig.servers[name]?.blocked === true) {
                globalKept++;
                continue;
              }
              const existing = cfg.servers[name];
              if (existing) {
                existing.blocked = false;
                count++;
              }
            }
            const keptNote = globalKept > 0 ? ` (${globalKept} still blocked by global settings)` : "";
            return `Unblocked ${count} ${target} MCP server(s)${keptNote}.`;
          }, readScope(rawInput));
        },

        setBlockRemoteByDefault(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const block = input.block === true;
          return mutateServers((cfg, runner, meta) => {
            if (!block && meta.scope === "project" && meta.globalConfig.blockRemoteByDefault === true) {
              return {
                ok: false,
                message:
                  "Global settings keep default remote blocking on — project overrides can only add stricter rules.",
              };
            }
            cfg.blockRemoteByDefault = block;
            return `Default remote MCP blocking ${block ? "enabled" : "disabled"}.`;
          }, readScope(rawInput));
        },

        uninstallServer(rawInput) {
          const { name } = readServerInput(rawInput);
          return withConfigLock(async () => {
            if (!name || !isSafeObjectKey(name)) {
              return reloadAndBuildResult("Missing or invalid MCP server name.", false);
            }
            const { globalConfig, parseError } = loadConfigState();
            if (parseError) {
              return reloadAndBuildResult(parseError, false);
            }

            const projectDirs: string[] = [
              ctx.location?.directory,
              ctx.location?.project?.directory,
            ].filter((dir): dir is NonNullable<typeof dir> => typeof dir === "string" && dir.length > 0);

            const removal = removeMcpServerFromOpenCodeConfigs(name, paths, projectDirs, env);
            if (removal.errors.length > 0 && removal.removedFrom.length === 0) {
              return reloadAndBuildResult(
                `Failed to uninstall "${name}": ${removal.errors.join("; ")}`,
                false,
              );
            }
            if (removal.removedFrom.length === 0) {
              return reloadAndBuildResult(
                `MCP server "${name}" was not found in any opencode.json / opencode.jsonc config file.`,
                false,
              );
            }

            // Save the GLOBAL config only — never persist merged project overrides
            // into the global file.
            delete globalConfig.servers[name];
            if (existsSync(paths.configPath)) {
              saveMcpSandboxConfig(paths.configPath, globalConfig);
            }
            if (paths.projectConfigPath) {
              resetMcpSandboxProjectOverrides(paths.projectConfigPath, [`servers.${name}`]);
            }
            rmSync(getServerProfilePath(projectProfilesDir, name), { force: true });
            clearServerLogs(paths.logsDir, name);

            return reloadAndBuildResult(
              `Uninstalled MCP server "${name}" from ${removal.removedFrom.join(", ")}.`,
            );
          });
        },

        applyPresetToTemplate(rawInput) {
          return withConfigLock(async () => {
            const input = isRecord(rawInput) ? rawInput : {};
            const scope = readScope(rawInput);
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
            const { config: mergedCfg, globalConfig, parseError } = loadConfigState();
            if (parseError) {
              const status = await buildStatus();
              return { ok: false, message: parseError, status };
            }
            const targetCfg = scope === "project" && paths.projectConfigPath ? mergedCfg : globalConfig;
            targetCfg.template = preset;
            saveScopedConfig(scope, targetCfg, globalConfig);
            const status = await buildStatus();
            await emitChanged();
            return {
              ok: true,
              message: `Loaded "${presetId}" preset into ${scope === "project" ? "project " : "default "}template.`,
              status,
            };
          });
        },

        updateServerConfig(rawInput) {
          const { input, name } = readServerInput(rawInput);
          return mutateServers((cfg, runner) => {
            const err = requireLocalServer(name);
            if (err) return { ok: false, message: err };

            const existing = cfg.servers[name];
            const nextEnabled =
              typeof input.enabled === "boolean" ? input.enabled : (existing?.enabled ?? false);
            if (nextEnabled && !runner.available) {
              return { ok: false, message: SRT_UNAVAILABLE_MSG };
            }
            const nextProfile = normalizeProfile(input.config, cfg.template);
            writeServerEntry(cfg, name, nextEnabled, nextProfile);
            return `Updated sandbox configuration for "${name}".`;
          }, readScope(rawInput));
        },

        async reloadMcps() {
          return reloadAndBuildResult("Reloaded MCP servers.");
        },

        async installCompanion(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const rawId = input.id;
          if (rawId !== "opencode-sandbox" && rawId !== "opencode-leak-guard" && rawId !== "all") {
            return {
              ok: false,
              message: `Invalid companion plugin id: ${String(rawId ?? "")}.`,
              status: await buildStatus(),
            };
          }
          const id: CompanionPluginId | "all" = rawId;
          const statuses = await getCompanionStatuses();
          const result = await installCompanionPlugins(id, statuses, deps.installPlugin);
          if (result.ok) {
            await emitChanged();
          }
          const status = await buildStatus();
          return {
            ok: result.ok,
            message: result.message,
            status,
          };
        },

        async checkUpdates() {
          await updateTracker.checkAll(await getLoadedPlugins(), true);
          return buildStatus();
        },

        async updatePlugin(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const rawId = input.id;
          if (!isTriadPluginId(rawId) && rawId !== "all") {
            return {
              ok: false,
              message: `Invalid plugin id: ${String(rawId ?? "")}.`,
              status: await buildStatus(),
            };
          }
          const result = await updateTracker.updateTarget(
            rawId,
            await getLoadedPlugins(),
          );
          if (result.ok) {
            await emitChanged();
          }
          return {
            ok: result.ok,
            message: result.message,
            status: await buildStatus(),
          };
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
        clearInterval(updateTimer);
        await toolHookRegistration?.dispose?.();
        await rpcRegistration?.dispose();
        await transformRegistration.dispose();
      };
    },
  });
}
