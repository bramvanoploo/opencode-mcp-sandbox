import { define as defineTuiPlugin } from "@opencode/plugin/tui/plugin";
import type { DialogSelectOption, ToastVariant } from "@opencode/plugin/tui/context";

import { cloneProfile, PRESETS, toSrtSettingsJson, type SrtProfileConfig } from "./config.js";
import {
  formatListInput,
  formatRpcError,
  formatSandboxLogEntry,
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
      if (!server.sandboxable) {
        await context.ui.dialog.alert({
          title: `${server.name} (Remote MCP)`,
          message: `Remote MCP servers (${server.url ?? "remote"}) run externally and cannot be sandboxed with srt.`,
        });
        return;
      }

      const action = await context.ui.dialog.select<string>({
        title: `MCP: ${server.name} [${server.sandboxEnabled ? "SANDBOXED" : "UNSANDBOXED"}]`,
        placeholder: server.command ? server.command.join(" ") : "Select an action",
        options: [
          {
            title: server.sandboxEnabled ? "Disable srt sandbox" : "Enable srt sandbox",
            value: "toggle",
            description: "Toggle srt sandboxing and reload MCP server",
          },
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
        ],
      });

      if (!action) return;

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
          title: "Edit default template",
          value: "__edit_template__",
          category: "Template",
          description: summarizeProfile(status.template),
        },
        ...status.servers.map((server): DialogSelectOption<string> => ({
          title: server.sandboxable
            ? `${server.name} [${server.sandboxEnabled ? "SANDBOXED" : "UNSANDBOXED"}]`
            : `${server.name} [REMOTE · cannot sandbox]`,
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

      if (picked === "__enable_all__") {
        const res = parseActionResult(await rpc.enableAllLocal({}));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }
      if (picked === "__disable_all__") {
        const res = parseActionResult(await rpc.disableAllLocal({}));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
        return;
      }
      if (picked === "__apply_template_all__") {
        const res = parseActionResult(await rpc.applyTemplateToAll({}));
        showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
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
          run: async () => {
            try {
              const res = parseActionResult(await rpc.enableAllLocal({}));
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.disable-all",
          title: "MCP Sandbox: Unsandbox all local servers",
          description: "Disable srt sandbox for all local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const res = parseActionResult(await rpc.disableAllLocal({}));
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
        },
        {
          id: "mcp-sandbox.apply-template-all",
          title: "MCP Sandbox: Apply template to all local servers",
          description: "Apply the pre-configured template to all local MCP servers",
          group: "MCP Sandbox",
          palette: true,
          run: async () => {
            try {
              const res = parseActionResult(await rpc.applyTemplateToAll({}));
              showToast(context.ui.toast, res.ok ? "success" : "error", res.message);
            } catch (error) {
              showToast(context.ui.toast, "error", `Failed: ${formatRpcError(error)}`);
            }
          },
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
                "",
                ...status.servers.map((s) =>
                  s.sandboxable
                    ? `- ${s.name} [local]: ${s.sandboxEnabled ? "SANDBOXED" : "unsandboxed"} (${s.runtimeStatus})`
                    : `- ${s.name} [remote]: not sandboxable (${s.url ?? "remote"})`,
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
      ],
    }));
  },
});
