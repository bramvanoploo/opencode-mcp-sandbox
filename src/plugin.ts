import { Plugin } from "@opencode/plugin";
import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";

import {
  cloneProfile,
  getConfigPaths,
  getPresetById,
  loadMcpSandboxConfig,
  normalizeProfile,
  saveMcpSandboxConfig,
  type McpSandboxConfigFile,
  type PresetId,
  type SrtProfileConfig,
} from "./config.js";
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
      const discovered = new Map<string, DiscoveredMcpServer>();
      let rpcRegistration: RpcRegistration<typeof McpSandboxRpc> | undefined;

      const getConfig = (): McpSandboxConfigFile => loadMcpSandboxConfig(paths.configPath);
      const getRunner = (cfg: McpSandboxConfigFile): SrtRunnerInfo =>
        (deps.resolveRunner ?? ((custom) => resolveSrtRunner(custom, env)))(cfg.srtCommand);

      const emitChanged = async () => {
        try {
          await rpcRegistration?.events.emit("changed", {});
        } catch {
          // Ignore event emit errors when no listeners are attached.
        }
      };

      const buildStatus = async (): Promise<McpSandboxStatusPayload> => {
        const cfg = getConfig();
        const runner = getRunner(cfg);

        const runtimeByName = new Map<string, { status: string; error?: string }>();
        try {
          const liveServers = await ctx.mcp.list();
          if (Array.isArray(liveServers)) {
            for (const item of liveServers) {
              if (!item || typeof item.name !== "string") continue;
              const statusObj = item.status;
              const statusStr = statusObj?.status ?? "unknown";
              const errorStr =
                statusObj && "error" in statusObj && typeof statusObj.error === "string"
                  ? statusObj.error
                  : undefined;
              runtimeByName.set(item.name, { status: statusStr, error: errorStr });
            }
          }
        } catch {
          // Ignore runtime list errors during startup/teardown.
        }

        const allNames = new Set<string>([...discovered.keys(), ...Object.keys(cfg.servers)]);
        const servers: McpServerStatusItem[] = [];

        for (const name of [...allNames].sort((a, b) => a.localeCompare(b))) {
          const info = discovered.get(name);
          const entry = cfg.servers[name];
          const type: "local" | "remote" = info?.type ?? "local";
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

      const transformRegistration = await ctx.mcp.transform((editor) => {
        const cfg = getConfig();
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

          const entry = cfg.servers[name];
          if (!entry?.enabled || serverCfg.disabled === true) {
            continue;
          }

          if (!runner.available) {
            continue;
          }

          const profilePath = writeServerProfileFile(paths.profilesDir, name, entry.config);
          editor.update(name, (draft) => {
            if (draft.type !== "local") return;
            draft.command = wrapCommandWithSrt(draft.command, runner.command, profilePath);
          });
        }
      });

      rpcRegistration = await ctx.rpc.register(McpSandboxRpc, {
        async status() {
          return buildStatus();
        },

        async toggleServer(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const name = typeof input.name === "string" ? input.name : "";
          if (!name) {
            return reloadAndBuildResult("Missing MCP server name.", false);
          }

          const cfg = getConfig();
          const info = discovered.get(name);
          if (info?.type === "remote") {
            return reloadAndBuildResult(
              `Remote MCP server "${name}" cannot be sandboxed with srt.`,
              false,
            );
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
            writeServerProfileFile(paths.profilesDir, name, profile);
          }
          saveMcpSandboxConfig(paths.configPath, cfg);

          return reloadAndBuildResult(
            `${nextEnabled ? "Enabled" : "Disabled"} srt sandbox for "${name}".`,
          );
        },

        async enableAllLocal() {
          const cfg = getConfig();
          const runner = getRunner(cfg);
          if (!runner.available) {
            return reloadAndBuildResult(
              "srt CLI is unavailable. Install @carderne/sandbox-runtime or add srt to PATH.",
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
            writeServerProfileFile(paths.profilesDir, name, profile);
            enabledCount++;
          }

          saveMcpSandboxConfig(paths.configPath, cfg);
          const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
          return reloadAndBuildResult(
            `Enabled srt sandbox for ${enabledCount} local MCP server(s)${remoteNote}.`,
          );
        },

        async disableAllLocal() {
          const cfg = getConfig();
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
        },

        async applyTemplateToServer(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const name = typeof input.name === "string" ? input.name : "";
          if (!name) {
            return reloadAndBuildResult("Missing MCP server name.", false);
          }

          const cfg = getConfig();
          const info = discovered.get(name);
          if (info?.type === "remote") {
            return reloadAndBuildResult(
              `Remote MCP server "${name}" cannot be sandboxed with srt.`,
              false,
            );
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
            writeServerProfileFile(paths.profilesDir, name, profile);
          }
          saveMcpSandboxConfig(paths.configPath, cfg);

          return reloadAndBuildResult(
            `Applied template to "${name}"${nextEnabled ? " and enabled sandbox" : ""}.`,
          );
        },

        async applyTemplateToAll(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const cfg = getConfig();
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
              writeServerProfileFile(paths.profilesDir, name, profile);
            }
            count++;
          }

          saveMcpSandboxConfig(paths.configPath, cfg);
          const remoteNote = skippedRemote > 0 ? ` (${skippedRemote} remote skipped)` : "";
          return reloadAndBuildResult(
            `Applied template to ${count} local MCP server(s)${remoteNote}.`,
          );
        },

        async updateTemplate(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const cfg = getConfig();
          cfg.template = normalizeProfile(input.template, cfg.template);
          saveMcpSandboxConfig(paths.configPath, cfg);
          const status = await buildStatus();
          await emitChanged();
          return {
            ok: true,
            message: "Saved default MCP sandbox template.",
            status,
          };
        },

        async applyPresetToTemplate(rawInput) {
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
          const cfg = getConfig();
          cfg.template = preset;
          saveMcpSandboxConfig(paths.configPath, cfg);
          const status = await buildStatus();
          await emitChanged();
          return {
            ok: true,
            message: `Loaded "${presetId}" preset into default template.`,
            status,
          };
        },

        async updateServerConfig(rawInput) {
          const input = isRecord(rawInput) ? rawInput : {};
          const name = typeof input.name === "string" ? input.name : "";
          if (!name) {
            return reloadAndBuildResult("Missing MCP server name.", false);
          }

          const cfg = getConfig();
          const info = discovered.get(name);
          if (info?.type === "remote") {
            return reloadAndBuildResult(
              `Remote MCP server "${name}" cannot be sandboxed with srt.`,
              false,
            );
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
            writeServerProfileFile(paths.profilesDir, name, nextProfile);
          }
          saveMcpSandboxConfig(paths.configPath, cfg);

          return reloadAndBuildResult(`Updated sandbox configuration for "${name}".`);
        },

        async reloadMcps() {
          return reloadAndBuildResult("Reloaded MCP servers.");
        },
      });

      return async () => {
        await rpcRegistration?.dispose();
        await transformRegistration.dispose();
      };
    },
  });
}
