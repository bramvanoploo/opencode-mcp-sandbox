import { Command, Plugin, SettingsPage } from "@opencode/plugin/gui";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import {
  cloneProfile,
  createDefaultTemplate,
  PRESETS,
  toSrtSettingsJson,
  type PresetId,
  type SrtProfileConfig,
} from "./config.js";
import {
  formatListInput,
  formatRpcError,
  isRecord,
  McpSandboxRpc,
  parseActionResult,
  parseListInput,
  type McpSandboxStatusPayload,
  type McpServerStatusItem,
} from "./rpc.js";

const DEFAULT_STATUS: McpSandboxStatusPayload = {
  srtAvailable: false,
  srtSource: "unavailable",
  srtCommand: [],
  configPath: "",
  profilesDir: "",
  template: createDefaultTemplate(),
  servers: [],
  localCount: 0,
  sandboxedCount: 0,
  remoteCount: 0,
};

export default Plugin.define({
  setup(ctx) {
    const [status, setStatus] = createSignal<McpSandboxStatusPayload>(DEFAULT_STATUS);
    const [busy, setBusy] = createSignal(false);
    const [templateDraft, setTemplateDraft] = createSignal<SrtProfileConfig>(createDefaultTemplate());

    const rpcOptions = () => {
      const directory = ctx.sessions.current()?.directory;
      return directory ? { location: { directory } } : {};
    };

    const showToast = (variant: "default" | "success" | "error", description: string) => {
      if (ctx.signal.aborted) return;
      ctx.toast.show({
        title: "MCP Sandbox",
        description,
        variant,
        icon: variant === "error" ? "circle-exclamation" : "mcp",
      });
    };

    const applyStatus = (next: unknown) => {
      if (!isRecord(next)) return;
      const typed = next as unknown as McpSandboxStatusPayload;
      setStatus(typed);
      setTemplateDraft(cloneProfile(typed.template));
    };

    const refreshStatus = async (notifyOnError = false) => {
      try {
        const raw = await ctx.client.rpc(McpSandboxRpc).status({}, rpcOptions());
        if (ctx.signal.aborted) return;
        applyStatus(raw);
      } catch (error) {
        if (notifyOnError) {
          showToast("error", `Failed to load MCP sandbox status: ${formatRpcError(error)}`);
        }
      }
    };

    const runAction = async (label: string, fn: () => Promise<unknown>) => {
      if (busy()) return;
      setBusy(true);
      try {
        const res = parseActionResult(await fn());
        if (ctx.signal.aborted) return;
        if (res.status) applyStatus(res.status);
        showToast(res.ok ? "success" : "error", res.message);
      } catch (error) {
        showToast("error", `Failed to ${label}: ${formatRpcError(error)}`);
      } finally {
        setBusy(false);
      }
    };

    const rpc = () => ctx.client.rpc(McpSandboxRpc);

    void refreshStatus(false);

    createEffect(() => {
      ctx.sessions.current()?.directory;
      void refreshStatus(false);
    });

    const unsubChanged = rpc().events.on("changed", () => {
      void refreshStatus(false);
    });
    onCleanup(unsubChanged);

    const ProfileEditor = (props: {
      profile: SrtProfileConfig;
      onChange: (next: SrtProfileConfig) => void;
    }) => {
      const updateNetList = (
        key: "allowedDomains" | "deniedDomains" | "allowUnixSockets",
        raw: string,
      ) => {
        const next = cloneProfile(props.profile);
        next.network[key] = parseListInput(raw);
        props.onChange(next);
      };

      const updateFsList = (
        key: "allowRead" | "denyRead" | "allowWrite" | "denyWrite",
        raw: string,
      ) => {
        const next = cloneProfile(props.profile);
        next.filesystem[key] = parseListInput(raw);
        props.onChange(next);
      };

      const updateBool = (
        key: "allowLocalBinding" | "allowAllUnixSockets" | "allowPty" | "enableWeakerNestedSandbox",
        value: boolean,
      ) => {
        const next = cloneProfile(props.profile);
        if (key === "allowLocalBinding" || key === "allowAllUnixSockets") {
          next.network[key] = value;
        } else {
          next[key] = value;
        }
        props.onChange(next);
      };

      return (
        <>
          <ctx.ui.SettingsRow
            title="Allowed domains"
            description="Comma-separated domains (empty blocks all outbound network)."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Allowed domains"
                placeholder="e.g. github.com, *.npmjs.org"
                value={formatListInput(props.profile.network.allowedDomains)}
                disabled={busy()}
                onInput={(val) => updateNetList("allowedDomains", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Denied domains"
            description="Comma-separated domains explicitly blocked."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Denied domains"
                placeholder="e.g. evil.example.com"
                value={formatListInput(props.profile.network.deniedDomains)}
                disabled={busy()}
                onInput={(val) => updateNetList("deniedDomains", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Allow read paths"
            description="Comma-separated paths readable inside the sandbox."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Allow read paths"
                placeholder="e.g. ., ~/.config"
                value={formatListInput(props.profile.filesystem.allowRead)}
                disabled={busy()}
                onInput={(val) => updateFsList("allowRead", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Deny read paths"
            description="Comma-separated paths blocked from reading."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Deny read paths"
                placeholder="e.g. ~/.ssh, ~/.aws, ~/.gnupg"
                value={formatListInput(props.profile.filesystem.denyRead)}
                disabled={busy()}
                onInput={(val) => updateFsList("denyRead", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Allow write paths"
            description="Comma-separated paths writable inside the sandbox."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Allow write paths"
                placeholder="e.g. ., /tmp"
                value={formatListInput(props.profile.filesystem.allowWrite)}
                disabled={busy()}
                onInput={(val) => updateFsList("allowWrite", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Deny write paths"
            description="Comma-separated paths protected from writes."
          >
            <div style={{ "min-width": "260px" }}>
              <ctx.ui.TextInput
                label="Deny write paths"
                placeholder="e.g. .env, .env.*, *.pem, *.key"
                value={formatListInput(props.profile.filesystem.denyWrite)}
                disabled={busy()}
                onInput={(val) => updateFsList("denyWrite", val)}
              />
            </div>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Allow local binding"
            description="Allow binding to localhost ports inside the sandbox."
          >
            <ctx.ui.Switch
              label="Allow local binding"
              hideLabel
              checked={props.profile.network.allowLocalBinding}
              disabled={busy()}
              onChange={(checked) => updateBool("allowLocalBinding", checked)}
            />
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Allow all Unix sockets"
            description="Allow connecting to Unix domain sockets inside the sandbox."
          >
            <ctx.ui.Switch
              label="Allow all Unix sockets"
              hideLabel
              checked={props.profile.network.allowAllUnixSockets}
              disabled={busy()}
              onChange={(checked) => updateBool("allowAllUnixSockets", checked)}
            />
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Allow PTY (macOS)"
            description="Allow pseudo-terminal operations inside the sandbox."
          >
            <ctx.ui.Switch
              label="Allow PTY"
              hideLabel
              checked={props.profile.allowPty}
              disabled={busy()}
              onChange={(checked) => updateBool("allowPty", checked)}
            />
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            title="Weaker nested sandbox"
            description="Enable weaker nested sandbox mode (for Docker/containerized environments)."
          >
            <ctx.ui.Switch
              label="Weaker nested sandbox"
              hideLabel
              checked={props.profile.enableWeakerNestedSandbox}
              disabled={busy()}
              onChange={(checked) => updateBool("enableWeakerNestedSandbox", checked)}
            />
          </ctx.ui.SettingsRow>
        </>
      );
    };

    const openServerConfigDialog = (server: McpServerStatusItem) => {
      const [draft, setDraft] = createSignal<SrtProfileConfig>(cloneProfile(server.config));
      const [showJson, setShowJson] = createSignal(false);

      ctx.dialogs.open((dialog) => (
        <ctx.ui.Dialog
          title={`MCP Sandbox: ${server.name}`}
          description={server.command ? server.command.join(" ") : undefined}
          size="large"
          footer={
            <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
              <ctx.ui.Button
                variant="neutral"
                disabled={busy()}
                onClick={() => setDraft(cloneProfile(status().template))}
              >
                Load default template
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="neutral"
                onClick={() => setShowJson((v) => !v)}
              >
                {showJson() ? "Hide srt JSON" : "Preview srt JSON"}
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="contrast"
                disabled={busy()}
                onClick={() => {
                  void runAction(`save config for ${server.name}`, () =>
                    rpc().updateServerConfig({ name: server.name, config: draft() }, rpcOptions()),
                  );
                  dialog.close();
                }}
              >
                Save & reload MCP
              </ctx.ui.Button>
              <ctx.ui.Button variant="ghost" onClick={() => dialog.close()}>
                Cancel
              </ctx.ui.Button>
            </div>
          }
        >
          <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
            <ctx.ui.SettingsSection title={`Individual srt rules for ${server.name}`}>
              <ProfileEditor profile={draft()} onChange={setDraft} />
            </ctx.ui.SettingsSection>
            <Show when={showJson()}>
              <ctx.ui.Code
                language="json"
                content={JSON.stringify(toSrtSettingsJson(draft()), null, 2)}
              />
            </Show>
          </div>
        </ctx.ui.Dialog>
      ));
    };

    ctx.add(SettingsPage, {
      id: ctx.id,
      title: "MCP Sandbox",
      icon: "mcp",
      entries: [
        {
          id: "bulk-actions",
          title: "Sandbox all local MCP servers",
          description: "One-click srt sandboxing for all configured local MCP servers",
        },
        {
          id: "template",
          title: "Default MCP sandbox template",
          description: "Pre-configure template rules applied to local MCP servers",
        },
        {
          id: "servers",
          title: "Configured MCP servers",
          description: "Toggle or customize srt sandboxing per local MCP server",
        },
      ],
      render: () => (
        <ctx.ui.SettingsLayout
          title="MCP Sandbox"
          description="Wrap local MCP servers with Anthropic Sandbox Runtime (srt). Remote MCP servers cannot be sandboxed."
          actions={
            <ctx.ui.Button
              variant="neutral"
              icon="refresh"
              disabled={busy()}
              onClick={() => void refreshStatus(true)}
            >
              Refresh
            </ctx.ui.Button>
          }
        >
          <ctx.ui.SettingsSection
            title="Overview & Quick Actions"
            footer={
              <span style={{ "font-size": "12px", opacity: 0.75 }}>
                {status().srtAvailable
                  ? `srt runtime: ${status().srtSource} (${status().srtCommand.join(" ")})`
                  : "srt runtime unavailable — install @carderne/sandbox-runtime or add srt to PATH."}
                {status().configPath ? ` · Config: ${status().configPath}` : ""}
              </span>
            }
          >
            <ctx.ui.SettingsRow
              id="bulk-actions"
              title={`Local MCP servers (${status().sandboxedCount}/${status().localCount} sandboxed)`}
              description={
                status().remoteCount > 0
                  ? `${status().remoteCount} remote server(s) detected — remote servers are automatically skipped.`
                  : "Apply or remove srt sandboxing across all configured local MCP servers."
              }
            >
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                <ctx.ui.Button
                  variant="contrast"
                  disabled={busy() || !status().srtAvailable || status().localCount === 0}
                  onClick={() =>
                    void runAction("sandbox all local MCP servers", () =>
                      rpc().enableAllLocal({}, rpcOptions()),
                    )
                  }
                >
                  Sandbox all local
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="neutral"
                  disabled={busy() || status().sandboxedCount === 0}
                  onClick={() =>
                    void runAction("unsandbox all local MCP servers", () =>
                      rpc().disableAllLocal({}, rpcOptions()),
                    )
                  }
                >
                  Unsandbox all
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="neutral"
                  disabled={busy() || status().localCount === 0}
                  onClick={() =>
                    void runAction("apply template to all local MCP servers", () =>
                      rpc().applyTemplateToAll({}, rpcOptions()),
                    )
                  }
                >
                  Apply template to all
                </ctx.ui.Button>
              </div>
            </ctx.ui.SettingsRow>
          </ctx.ui.SettingsSection>

          <ctx.ui.SettingsSection title="Default Template">
            <ctx.ui.SettingsRow
              id="template"
              title="Template presets"
              description="Load a starting preset into the default template, then customize below."
            >
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                <For each={PRESETS}>
                  {(preset) => (
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction(`load ${preset.id} preset`, () =>
                          rpc().applyPresetToTemplate(
                            { presetId: preset.id as PresetId },
                            rpcOptions(),
                          ),
                        )
                      }
                    >
                      {preset.id}
                    </ctx.ui.Button>
                  )}
                </For>
              </div>
            </ctx.ui.SettingsRow>
            <ProfileEditor profile={templateDraft()} onChange={setTemplateDraft} />
            <ctx.ui.SettingsRow
              title="Save template"
              description="Save changes to the default template (existing customized servers keep their own rules until you apply the template)."
            >
              <div style={{ display: "flex", gap: "8px" }}>
                <ctx.ui.Button
                  variant="contrast"
                  disabled={busy()}
                  onClick={() =>
                    void runAction("save template", () =>
                      rpc().updateTemplate({ template: templateDraft() }, rpcOptions()),
                    )
                  }
                >
                  Save template
                </ctx.ui.Button>
              </div>
            </ctx.ui.SettingsRow>
          </ctx.ui.SettingsSection>

          <ctx.ui.SettingsSection title="Configured MCP Servers">
            <Show
              when={status().servers.length > 0}
              fallback={
                <ctx.ui.SettingsRow
                  id="servers"
                  title="No MCP servers configured"
                  description="Add MCP servers in opencode.json to manage their srt sandboxes here."
                />
              }
            >
              <For each={status().servers}>
                {(server) => (
                  <ctx.ui.SettingsRow
                    id={server === status().servers[0] ? "servers" : undefined}
                    title={`${server.name} · ${server.type === "local" ? "Local" : "Remote"}`}
                    description={
                      server.type === "remote"
                        ? `Remote (${server.url ?? "HTTP/SSE"}) · ${server.runtimeStatus} · Cannot be sandboxed`
                        : `${server.command ? server.command.join(" ") : "local command"} · ${server.runtimeStatus}`
                    }
                  >
                    <Show
                      when={server.sandboxable}
                      fallback={
                        <span style={{ "font-size": "12px", opacity: 0.65 }}>
                          Remote (not sandboxable)
                        </span>
                      }
                    >
                      <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
                        <ctx.ui.Button
                          variant="neutral"
                          size="small"
                          disabled={busy()}
                          onClick={() =>
                            void runAction(`apply template to ${server.name}`, () =>
                              rpc().applyTemplateToServer({ name: server.name }, rpcOptions()),
                            )
                          }
                        >
                          Apply template
                        </ctx.ui.Button>
                        <ctx.ui.Button
                          variant="neutral"
                          size="small"
                          disabled={busy()}
                          onClick={() => openServerConfigDialog(server)}
                        >
                          Customize
                        </ctx.ui.Button>
                        <ctx.ui.Switch
                          label={`Sandbox ${server.name}`}
                          hideLabel
                          checked={server.sandboxEnabled}
                          disabled={busy() || !status().srtAvailable}
                          onChange={(checked) =>
                            void runAction(`toggle ${server.name}`, () =>
                              rpc().toggleServer(
                                { name: server.name, enabled: checked },
                                rpcOptions(),
                              ),
                            )
                          }
                        />
                      </div>
                    </Show>
                  </ctx.ui.SettingsRow>
                )}
              </For>
            </Show>
          </ctx.ui.SettingsSection>
        </ctx.ui.SettingsLayout>
      ),
    });

    ctx.add(Command, {
      id: "mcp-sandbox.enable-all",
      title: "MCP Sandbox: Sandbox all local servers",
      description: "Apply srt sandbox to all configured local MCP servers",
      run: () =>
        void runAction("sandbox all local MCP servers", () =>
          rpc().enableAllLocal({}, rpcOptions()),
        ),
    });

    ctx.add(Command, {
      id: "mcp-sandbox.disable-all",
      title: "MCP Sandbox: Unsandbox all local servers",
      description: "Remove srt sandbox from all local MCP servers",
      run: () =>
        void runAction("unsandbox all local MCP servers", () =>
          rpc().disableAllLocal({}, rpcOptions()),
        ),
    });

    ctx.add(Command, {
      id: "mcp-sandbox.apply-template-all",
      title: "MCP Sandbox: Apply template to all local servers",
      description: "Apply the pre-configured template to all local MCP servers",
      run: () =>
        void runAction("apply template to all local MCP servers", () =>
          rpc().applyTemplateToAll({}, rpcOptions()),
        ),
    });
  },
});
