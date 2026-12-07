import { define as defineTuiPlugin } from "@opencode/plugin/tui/plugin";
import type { DialogSelectOption, ToastVariant } from "@opencode/plugin/tui/context";

import { cloneProfile, PRESETS, toSrtSettingsJson, type SrtProfileConfig } from "./config.js";
import {
  formatListInput,
  formatRpcError,
  formatSandboxLogEntry,
  getOutdatedPlugins,
  isRecord,
  McpSandboxRpc,
  parseActionResult,
  parseListInput,
  type McpSandboxStatusPayload,
  type McpServerStatusItem,
  type ServerLogsPayload,
} from "./rpc.js";

function showToast(
  toast: { show: (opts: { variant?: ToastVariant; title?: string; message: string }) => void },
  variant: ToastVariant,
  message: string,
) {
  toast.show({ variant, title: "MCP Sandbox", message });
}

function summarizeProfile(profile: SrtProfileConfig): string {
  const domains = profile.network.allowedDomains.length;
  const readCount = profile.filesystem.allowRead.length;
  const writeCount = profile.filesystem.allowWrite.length;
  return `${domains} domain(s), ${readCount} allowRead, ${writeCount} allowWrite`;
}

export default defineTuiPlugin({
  id: "opencode-mcp-sandbox",
  async setup(context) {
    const rpc = context.client.rpc(McpSandboxRpc);

    async function fetchStatus(): Promise<McpSandboxStatusPayload> {
      return (await rpc.status({})) as McpSandboxStatusPayload;
    }

    async function runAction(call: () => Promise<unknown>): Promise<void> {
      const res = parseActionResult(await call());
      showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
    }

    async function runActionSafe(call: () => Promise<unknown>): Promise<void> {
      try {
        await runAction(call);
      } catch (error) {
        showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
      }
    }

    async function editProfileInteractive(
      title: string,
      initial: SrtProfileConfig,
      onSave: (next: SrtProfileConfig) => Promise<void>,
    ): Promise<void> {
      let draft = cloneProfile(initial);

      while (true) {
        const choice = await context.ui.dialog.select<string>({
          title,
          placeholder: "Select a field to edit",
          options: [
            {
              title: "Allowed domains",
              value: "allowedDomains",
              description: formatListInput(draft.network.allowedDomains) || "(none — all network blocked)",
            },
            {
              title: "Denied domains",
              value: "deniedDomains",
              description: formatListInput(draft.network.deniedDomains) || "(none)",
            },
            {
              title: "Allow read paths",
              value: "allowRead",
              description: formatListInput(draft.filesystem.allowRead) || "(none)",
            },
            {
              title: "Deny read paths",
              value: "denyRead",
              description: formatListInput(draft.filesystem.denyRead) || "(none)",
            },
            {
              title: "Allow write paths",
              value: "allowWrite",
              description: formatListInput(draft.filesystem.allowWrite) || "(none)",
            },
            {
              title: "Deny write paths",
              value: "denyWrite",
              description: formatListInput(draft.filesystem.denyWrite) || "(none)",
            },
            {
              title: `Allow local binding: ${draft.network.allowLocalBinding ? "ON" : "OFF"}`,
              value: "allowLocalBinding",
              description: "Allow binding to localhost/127.0.0.1 ports inside sandbox",
            },
            {
              title: `Allow all Unix sockets: ${draft.network.allowAllUnixSockets ? "ON" : "OFF"}`,
              value: "allowAllUnixSockets",
              description: "Allow connecting to Unix domain sockets inside sandbox",
            },
            {
              title: "Save changes",
              value: "save",
              description: "Persist this sandbox configuration",
            },
          ],
        });

        if (!choice) return;

        if (choice === "save") {
          await onSave(draft);
          return;
        }

        if (choice === "allowLocalBinding") {
          draft.network.allowLocalBinding = !draft.network.allowLocalBinding;
          continue;
        }

        if (choice === "allowAllUnixSockets") {
          draft.network.allowAllUnixSockets = !draft.network.allowAllUnixSockets;
          continue;
        }

        const listPrompts: Record<string, { label: string; get: () => string[]; set: (v: string[]) => void }> = {
          allowedDomains: {
            label: "Allowed domains (comma-separated, e.g. github.com, *.npmjs.org)",
            get: () => draft.network.allowedDomains,
            set: (v) => {
              draft.network.allowedDomains = v;
            },
          },
          deniedDomains: {
            label: "Denied domains (comma-separated)",
            get: () => draft.network.deniedDomains,
            set: (v) => {
              draft.network.deniedDomains = v;
            },
          },
          allowRead: {
            label: "Allow read paths (comma-separated, e.g. ., ~/.config)",
            get: () => draft.filesystem.allowRead,
            set: (v) => {
              draft.filesystem.allowRead = v;
            },
          },
          denyRead: {
            label: "Deny read paths (comma-separated, e.g. ~/.ssh, ~/.aws)",
            get: () => draft.filesystem.denyRead,
            set: (v) => {
              draft.filesystem.denyRead = v;
            },
          },
          allowWrite: {
            label: "Allow write paths (comma-separated, e.g. ., /tmp)",
            get: () => draft.filesystem.allowWrite,
            set: (v) => {
              draft.filesystem.allowWrite = v;
            },
          },
          denyWrite: {
            label: "Deny write paths (comma-separated, e.g. .env, *.pem)",
            get: () => draft.filesystem.denyWrite,
            set: (v) => {
              draft.filesystem.denyWrite = v;
            },
          },
        };

        const field = listPrompts[choice];
        if (!field) continue;

        const nextRaw = await context.ui.dialog.prompt({
          title: field.label,
          value: formatListInput(field.get()),
          placeholder: "Leave empty for none",
        });
        if (nextRaw !== undefined) {
          field.set(parseListInput(nextRaw));
        }
      }
    }

    async function openServerMenu(server: McpServerStatusItem): Promise<void> {
      const blockOption: DialogSelectOption<string> = {
        title: server.blocked ? "Unblock MCP server" : "Block MCP server",
        value: "toggle-block",
        description: server.blocked
          ? "Allow OpenCode to load and run tools from this MCP server"
          : "Remove from OpenCode and block all tool calls from this MCP server",
      };
      const uninstallOption: DialogSelectOption<string> = {
        title: "Uninstall MCP server",
        value: "uninstall",
        description: "Remove this server from opencode.json / opencode.jsonc and clean up plugin data",
      };

      const options: DialogSelectOption<string>[] = server.sandboxable
        ? [
            {
              title: server.sandboxEnabled ? "Disable srt sandbox" : "Enable srt sandbox",
              value: "toggle",
              description: "Toggle srt sandboxing and reload MCP server",
            },
            blockOption,
            {
              title: "Apply default template",
              value: "apply-template",
              description: "Overwrite this server's sandbox rules with the default template",
            },
            {
              title: "Customize sandbox config",
              value: "edit",
              description: summarizeProfile(server.config),
            },
            {
              title: "View generated srt settings JSON",
              value: "view-json",
              description: server.profilePath ?? "",
            },
            {
              title: "View sandbox logs (allowed / blocked)",
              value: "view-logs",
              description: "Inspect recent sandboxed allow/block history for this server",
            },
            {
              title: "Clear sandbox logs",
              value: "clear-logs",
              description: "Delete stored sandbox log files for this server",
            },
            uninstallOption,
          ]
        : [blockOption, uninstallOption];

      const badge = server.blocked
        ? "BLOCKED"
        : server.sandboxable
          ? server.sandboxEnabled
            ? "SANDBOXED"
            : "UNSANDBOXED"
          : "REMOTE";

      const action = await context.ui.dialog.select<string>({
        title: `MCP: ${server.name} [${badge}]`,
        placeholder: server.command
          ? server.command.join(" ")
          : (server.url ?? "Select an action"),
        options,
      });

      if (!action) return;

      if (action === "toggle-block") {
        const res = parseActionResult(
          await rpc.blockServer({ name: server.name, blocked: !server.blocked }),
        );
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }

      if (action === "uninstall") {
        const confirmed = await context.ui.dialog.confirm({
          title: `Uninstall "${server.name}"?`,
          message: `This will remove "${server.name}" from opencode.json / opencode.jsonc and delete its sandbox profile and logs.`,
        });
        if (!confirmed) return;
        const res = parseActionResult(await rpc.uninstallServer({ name: server.name }));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }

      if (action === "toggle") {
        const res = parseActionResult(await rpc.toggleServer({ name: server.name }));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }

      if (action === "apply-template") {
        const res = parseActionResult(await rpc.applyTemplateToServer({ name: server.name }));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }

      if (action === "edit") {
        await editProfileInteractive(`Edit sandbox: ${server.name}`, server.config, async (next) => {
          const res = parseActionResult(
            await rpc.updateServerConfig({ name: server.name, config: next }),
          );
          showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        });
        return;
      }

      if (action === "view-json") {
        await context.ui.dialog.alert({
          title: `srt settings (user rules): ${server.name}`,
          message: JSON.stringify(toSrtSettingsJson(server.config), null, 2),
        });
        return;
      }

      if (action === "view-logs") {
        const raw = await rpc.getServerLogs({ name: server.name, filter: "all", limit: 100 });
        const logs = isRecord(raw) ? (raw as unknown as ServerLogsPayload) : undefined;
        const lines =
          logs && logs.entries.length > 0
            ? logs.entries.map(formatSandboxLogEntry)
            : ["No sandbox events recorded yet."];
        await context.ui.dialog.alert({
          title: `Logs: ${server.name} (${logs?.allowedCount ?? 0} allowed, ${logs?.blockedCount ?? 0} blocked)`,
          message: lines.join("\n"),
        });
        return;
      }

      if (action === "clear-logs") {
        const res = parseActionResult(await rpc.clearServerLogs({ name: server.name }));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
      }
    }

    async function openManageDialog(): Promise<void> {
      const status = await fetchStatus();
      if (status.servers.length === 0) {
        await context.ui.dialog.alert({
          title: "MCP Sandbox",
          message: "No MCP servers are currently configured in OpenCode.",
        });
        return;
      }

      const options: DialogSelectOption<string>[] = [
        {
          title: `Sandbox all local servers (${status.sandboxedCount}/${status.localCount})`,
          value: "__enable_all__",
          category: "Bulk actions",
          description: "Apply srt sandbox to every local MCP server (skips remote)",
        },
        {
          title: "Unsandbox all local servers",
          value: "__disable_all__",
          category: "Bulk actions",
          description: "Remove srt wrapper from all local MCP servers",
        },
        {
          title: "Apply default template to all local servers",
          value: "__apply_template_all__",
          category: "Bulk actions",
          description: summarizeProfile(status.template),
        },
        {
          title: "Block all MCP servers (block everything)",
          value: "__block_all__",
          category: "Blocking",
          description: "Remove all local & remote MCP servers from OpenCode and block their tool calls",
        },
        {
          title: "Unblock all MCP servers",
          value: "__unblock_all__",
          category: "Blocking",
          description: "Allow all configured local & remote MCP servers",
        },
        ...(status.remoteCount > 0
          ? [
              {
                title: "Block all remote MCP servers",
                value: "__block_all_remote__",
                category: "Blocking",
                description: "Block all remote HTTP/SSE MCP servers and block new remote servers by default",
              },
              {
                title: "Unblock all remote MCP servers",
                value: "__unblock_all_remote__",
                category: "Blocking",
                description: "Allow remote HTTP/SSE MCP servers",
              },
            ]
          : []),
        {
          title: "Edit default template",
          value: "__edit_template__",
          category: "Template",
          description: summarizeProfile(status.template),
        },
        ...status.servers.map((server): DialogSelectOption<string> => ({
          title: server.blocked
            ? `${server.name} [BLOCKED]`
            : server.sandboxable
              ? `${server.name} [${server.sandboxEnabled ? "SANDBOXED" : "UNSANDBOXED"}]`
              : `${server.name} [REMOTE · not sandboxed]`,
          value: `server:${server.name}`,
          category: server.sandboxable ? "Local MCP servers" : "Remote MCP servers",
          description: server.sandboxable
            ? `${server.runtimeStatus} · ${summarizeProfile(server.config)}`
            : `${server.runtimeStatus} · ${server.url ?? "remote"}`,
        })),
      ];

      const picked = await context.ui.dialog.select<string>({
        title: "MCP Sandbox Manager",
        placeholder: "Choose a server or bulk action",
        options,
      });

      if (!picked) return;

      const quickActions: Record<string, () => Promise<unknown>> = {
        __enable_all__: () => rpc.enableAllLocal({}),
        __disable_all__: () => rpc.disableAllLocal({}),
        __apply_template_all__: () => rpc.applyTemplateToAll({}),
        __block_all__: () => rpc.blockAll({}),
        __unblock_all__: () => rpc.unblockAll({}),
        __block_all_remote__: () => rpc.blockAllRemote({}),
        __unblock_all_remote__: () => rpc.unblockAllRemote({}),
      };
      const quickAction = quickActions[picked];
      if (quickAction) {
        await runAction(quickAction);
        return;
      }
      if (picked === "__edit_template__") {
        await editTemplateFlow(status.template);
        return;
      }
      if (picked.startsWith("server:")) {
        const name = picked.slice("server:".length);
        const server = status.servers.find((s) => s.name === name);
        if (server) {
          await openServerMenu(server);
        }
      }
    }

    async function editTemplateFlow(currentTemplate: SrtProfileConfig): Promise<void> {
      const choice = await context.ui.dialog.select<string>({
        title: "MCP Sandbox Default Template",
        placeholder: "Edit fields or load a preset",
        options: [
          {
            title: "Edit template fields",
            value: "edit",
            description: summarizeProfile(currentTemplate),
          },
          ...PRESETS.map((preset) => ({
            title: `Load preset: ${preset.label}`,
            value: `preset:${preset.id}`,
            description: preset.description,
          })),
        ],
      });

      if (!choice) return;

      if (choice === "edit") {
        await editProfileInteractive("Edit Default MCP Sandbox Template", currentTemplate, async (next) => {
          const res = parseActionResult(await rpc.updateTemplate({ template: next }));
          showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        });
        return;
      }

      if (choice.startsWith("preset:")) {
        const presetId = choice.slice("preset:".length) as "strict" | "workspace" | "networked-npm";
        const res = parseActionResult(await rpc.applyPresetToTemplate({ presetId }));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "mcp-sandbox.manage",
          title: "MCP Sandbox: Manage servers",
          description: "Sandbox or configure individual local MCP servers and templates",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              await openManageDialog();
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.enable-all",
          title: "MCP Sandbox: Sandbox all local servers",
          description: "Apply srt sandbox to all configured local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: () => runActionSafe(() => rpc.enableAllLocal({})),
        },
        {
          id: "mcp-sandbox.disable-all",
          title: "MCP Sandbox: Unsandbox all local servers",
          description: "Disable srt sandbox for all local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: () => runActionSafe(() => rpc.disableAllLocal({})),
        },
        {
          id: "mcp-sandbox.apply-template-all",
          title: "MCP Sandbox: Apply template to all local servers",
          description: "Apply the pre-configured template to all local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: () => runActionSafe(() => rpc.applyTemplateToAll({})),
        },
        {
          id: "mcp-sandbox.edit-template",
          title: "MCP Sandbox: Edit default template",
          description: "Configure the template applied to local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              await editTemplateFlow(status.template);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.block-all",
          title: "MCP Sandbox: Block all MCP servers",
          description: "Block all local and remote MCP servers and their tool calls",
          group: "MCP Sandbox",
          palette: true,
          run: () => runActionSafe(() => rpc.blockAll({})),
        },
        {
          id: "mcp-sandbox.unblock-all",
          title: "MCP Sandbox: Unblock all MCP servers",
          description: "Unblock all local and remote MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: () => runActionSafe(() => rpc.unblockAll({})),
        },
        {
          id: "mcp-sandbox.status",
          title: "MCP Sandbox: Show status",
          description: "Show srt runtime and MCP server sandbox states",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              const lines = [
                `srt runtime: ${status.srtAvailable ? `${status.srtSource} (${status.srtCommand.join(" ")})` : "unavailable"}`,
                `Config: ${status.configPath}`,
                ...(status.configError ? [`Config error: ${status.configError}`] : []),
                `Local servers: ${status.sandboxedCount}/${status.localCount} sandboxed`,
                `Remote servers: ${status.remoteCount} (cannot be sandboxed)`,
                `Blocked servers: ${status.blockedCount ?? 0} (block remote by default: ${status.blockRemoteByDefault ? "on" : "off"})`,
                "",
                ...(status.companions && status.companions.length > 0
                  ? [
                      "Companion Plugins:",
                      ...status.companions.map((c) => {
                        const state = c.failedError
                          ? `FAILED (${c.failedError})`
                          : c.pendingRestart
                            ? "installed (restart OpenCode)"
                            : c.installed
                              ? "installed"
                              : "NOT INSTALLED — strongly recommended";
                        return `- ${c.title}: ${state}`;
                      }),
                      "",
                    ]
                  : []),
                ...status.servers.map((s) =>
                  s.blocked
                    ? `- ${s.name} [${s.type}]: BLOCKED`
                    : s.sandboxable
                      ? `- ${s.name} [local]: ${s.sandboxEnabled ? "SANDBOXED" : "unsandboxed"} (${s.runtimeStatus})`
                      : `- ${s.name} [remote]: allowed (${s.url ?? "remote"})`,
                ),
              ];
              await context.ui.dialog.alert({
                title: "MCP Sandbox Status",
                message: lines.join("\n"),
              });
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.install-companions",
          title: "MCP Sandbox: Install companion plugins",
          description: "Strongly recommended: install opencode-sandbox and opencode-leak-guard",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const status = await fetchStatus();
              const missing = (status.companions ?? []).filter((c) => !c.installed);
              if (missing.length === 0) {
                showToast(context.ui.toast, "success", "All companion plugins are already installed.");
                return;
              }
              const choice = await context.ui.dialog.select<string>({
                title: "Install Companion Plugins",
                placeholder: "Choose a companion plugin to install",
                options: [
                  ...(missing.length > 1
                    ? [
                        {
                          title: "Install both (opencode-sandbox + opencode-leak-guard)",
                          value: "all",
                          description:
                            "Strongly recommended: adds built-in tool sandboxing and egress/secret leak protection.",
                        },
                      ]
                    : []),
                  ...missing.map((c) => ({
                    title: `Install ${c.title} (${c.packageName})`,
                    value: c.id,
                    description: c.recommendation,
                  })),
                ],
              });
              if (!choice) return;
              const res = parseActionResult(
                await rpc.installCompanion({
                  id: choice as "opencode-sandbox" | "opencode-leak-guard" | "all",
                }),
              );
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.update-plugins",
          title: "MCP Sandbox: Check & update security plugins",
          description: "Check npm for updates and update opencode-mcp-sandbox and companion plugins",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const status = (await rpc.checkUpdates({})) as McpSandboxStatusPayload;
              const candidates = getOutdatedPlugins(status);
              if (candidates.length === 0) {
                showToast(context.ui.toast, "info", "All installed security plugins are up to date.");
                return;
              }
              const options = [
                ...(candidates.length > 1
                  ? [
                      {
                        title: `Update all (${candidates.length} outdated)`,
                        value: "all",
                        description: candidates.map((c) => `${c.title} -> v${c.latestVersion}`).join(", "),
                      },
                    ]
                  : []),
                ...candidates.map((c) => ({
                  title: `Update ${c.title} (${c.installedVersion ?? "?"} -> v${c.latestVersion})`,
                  value: c.id,
                  description: c.packageName,
                })),
              ];
              const choice = await context.ui.dialog.select<string>({
                title: "Update Security Plugins",
                placeholder: "Choose a plugin to update",
                options,
              });
              if (!choice) return;
              const res = parseActionResult(await rpc.updatePlugin({ id: choice }));
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
      ],
    }));
  },
});
