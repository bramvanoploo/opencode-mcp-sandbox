import { Command, Plugin, SettingsPage } from "@opencode/plugin/gui";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import {
  cloneProfile,
  createDefaultTemplate,
  PRESETS,
  profilesEqual,
  toSrtSettingsJson,
  type PresetId,
  type SrtProfileConfig,
} from "./config.js";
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
  type SandboxLogFilter,
  type ServerLogsPayload,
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

const LOG_FILTERS: readonly SandboxLogFilter[] = ["all", "allowed", "blocked"];

export default Plugin.define({
  setup(ctx) {
    const [status, setStatus] = createSignal<McpSandboxStatusPayload>(DEFAULT_STATUS);
    const [busy, setBusy] = createSignal(false);
    const [templateDraft, setTemplateDraft] = createSignal<SrtProfileConfig>(createDefaultTemplate());
    const [templateDirty, setTemplateDirty] = createSignal(false);
    const [templateExpanded, setTemplateExpanded] = createSignal(false);
    const [remoteExpanded, setRemoteExpanded] = createSignal(false);

    const localServers = () => status().servers.filter((s) => s.sandboxable);
    const remoteServers = () => status().servers.filter((s) => !s.sandboxable);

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
      if (!templateDirty()) {
        setTemplateDraft(cloneProfile(typed.template));
      }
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

    const runAction = async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (busy()) return false;
      setBusy(true);
      try {
        const res = parseActionResult(await fn());
        if (ctx.signal.aborted) return false;
        if (res.status) applyStatus(res.status);
        showToast(res.ok ? "success" : "error", res.message);
        return res.ok;
      } catch (error) {
        showToast("error", `Failed to ${label}: ${formatRpcError(error)}`);
        return false;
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

    const openConfigFile = async () => {
      const path = status().configPath;
      if (!path) return;
      try {
        await rpc().ensureConfigFile({}, rpcOptions());
        if (ctx.desktop) {
          await ctx.desktop.launch(path);
          return;
        }
        await ctx.system.copy(path);
        showToast("default", `Copied config path: ${path}`);
      } catch (error) {
        showToast("error", `Could not open ${path}: ${formatRpcError(error)}`);
      }
    };

    const ServerLogsPanel = (props: {
      serverName: string;
      logs: ServerLogsPayload | undefined;
      filter: SandboxLogFilter;
      query: string;
      onFilterChange: (next: SandboxLogFilter) => void;
      onQueryChange: (next: string) => void;
      onRefresh: () => void;
      onClear: () => void;
    }) => {
      const filteredEntries = () => {
        if (!props.logs) return [];
        const needle = props.query.trim().toLowerCase();
        if (!needle) return props.logs.entries;
        return props.logs.entries.filter(
          (entry) =>
            entry.message.toLowerCase().includes(needle) ||
            entry.kind.toLowerCase().includes(needle),
        );
      };

      const formattedText = () => {
        if (!props.logs || props.logs.entries.length === 0) {
          return "No sandbox events recorded yet. Enable the sandbox for this server to start logging.";
        }
        const entries = filteredEntries();
        if (entries.length === 0) {
          return `No log entries match "${props.query.trim()}".`;
        }
        return entries.map(formatSandboxLogEntry).join("\n");
      };

      return (
        <>
          <ctx.ui.SettingsRow
            title={`Sandbox logs: ${props.serverName}`}
            description={
              props.logs
                ? `${props.logs.allowedCount} allowed · ${props.logs.blockedCount} blocked · ${Math.ceil(props.logs.sizeBytes / 1024)} KB`
                : "Loading sandbox history..."
            }
          >
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
              <div style={{ "min-width": "170px" }}>
                <ctx.ui.TextInput
                  label={`Filter ${props.serverName} logs`}
                  type="search"
                  placeholder="Filter by keyword..."
                  value={props.query}
                  onInput={props.onQueryChange}
                />
              </div>
              <For each={LOG_FILTERS}>
                {(filterKind) => (
                  <ctx.ui.Button
                    variant={props.filter === filterKind ? "contrast" : "neutral"}
                    size="small"
                    onClick={() => props.onFilterChange(filterKind)}
                  >
                    {filterKind}
                  </ctx.ui.Button>
                )}
              </For>
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon="refresh"
                onClick={() => props.onRefresh()}
              >
                Refresh
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="danger"
                size="small"
                onClick={() => props.onClear()}
              >
                Clear
              </ctx.ui.Button>
            </div>
          </ctx.ui.SettingsRow>
          <div style={{ padding: "8px 16px", "max-height": "280px", "overflow-y": "auto" }}>
            <ctx.ui.Code language="text" content={formattedText()} />
          </div>
        </>
      );
    };

    const LocalServerRow = (props: { server: McpServerStatusItem; isFirst: boolean }) => {
      const [expanded, setExpanded] = createSignal(false);
      const [draft, setDraft] = createSignal<SrtProfileConfig>(cloneProfile(props.server.config));
      const [dirty, setDirty] = createSignal(false);
      const [showJson, setShowJson] = createSignal(false);
      const [logsExpanded, setLogsExpanded] = createSignal(false);
      const [logs, setLogs] = createSignal<ServerLogsPayload | undefined>(undefined);
      const [logFilter, setLogFilter] = createSignal<SandboxLogFilter>("all");
      const [logQuery, setLogQuery] = createSignal("");

      createEffect(() => {
        const latest = props.server.config;
        if (!dirty()) {
          setDraft(cloneProfile(latest));
        }
      });

      const isDefault = () => !dirty() && profilesEqual(props.server.config, status().template);

      const loadLogs = async (filter: SandboxLogFilter = logFilter()) => {
        try {
          const raw = await rpc().getServerLogs(
            { name: props.server.name, filter, limit: 150 },
            rpcOptions(),
          );
          if (ctx.signal.aborted || !isRecord(raw)) return;
          setLogs(raw as unknown as ServerLogsPayload);
        } catch (error) {
          showToast("error", `Failed to load logs for ${props.server.name}: ${formatRpcError(error)}`);
        }
      };

      const clearLogs = async () => {
        try {
          const raw = await rpc().clearServerLogs({ name: props.server.name }, rpcOptions());
          if (ctx.signal.aborted) return;
          const msg = isRecord(raw) && typeof raw.message === "string" ? raw.message : "Logs cleared";
          showToast("success", msg);
          await loadLogs();
        } catch (error) {
          showToast("error", `Failed to clear logs for ${props.server.name}: ${formatRpcError(error)}`);
        }
      };

      return (
        <>
          <ctx.ui.SettingsRow
            id={props.isFirst ? "servers" : undefined}
            title={`${props.server.name} · ${isDefault() ? "Default template" : "Modified"}`}
            description={`${props.server.command ? props.server.command.join(" ") : "local command"} · ${props.server.runtimeStatus}`}
          >
            <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon={logsExpanded() ? "chevron-down" : "console"}
                disabled={busy()}
                onClick={() => {
                  const next = !logsExpanded();
                  setLogsExpanded(next);
                  if (next) {
                    setExpanded(false);
                    void loadLogs();
                  }
                }}
              >
                Logs
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon={expanded() ? "chevron-down" : "chevron-right"}
                disabled={busy()}
                onClick={() => {
                  const next = !expanded();
                  setExpanded(next);
                  if (next) setLogsExpanded(false);
                }}
              >
                {expanded() ? "Collapse" : "Configure"}
              </ctx.ui.Button>
              <ctx.ui.Switch
                label={`Sandbox ${props.server.name}`}
                hideLabel
                checked={props.server.sandboxEnabled}
                disabled={busy() || !status().srtAvailable}
                onChange={(checked) => {
                  void runAction(`toggle ${props.server.name}`, () =>
                    rpc().toggleServer({ name: props.server.name, enabled: checked }, rpcOptions()),
                  ).then((ok) => {
                    if (ok && logsExpanded()) void loadLogs();
                  });
                }}
              />
            </div>
          </ctx.ui.SettingsRow>
          <Show when={expanded()}>
            <ProfileEditor
              profile={draft()}
              onChange={(next) => {
                setDirty(true);
                setDraft(next);
              }}
            />
            <ctx.ui.SettingsRow
              title={`Actions for ${props.server.name}`}
              description="Apply this server's customized rules and reload MCP, or preview the generated srt JSON."
            >
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  onClick={() => setShowJson((prev) => !prev)}
                >
                  {showJson() ? "Hide srt JSON" : "Preview srt JSON"}
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  size="small"
                  disabled={busy()}
                  onClick={() => {
                    void runAction(`apply template for ${props.server.name}`, () =>
                      rpc().updateServerConfig(
                        { name: props.server.name, config: draft() },
                        rpcOptions(),
                      ),
                    ).then((ok) => {
                      if (ok) {
                        setDirty(false);
                        if (logsExpanded()) void loadLogs();
                      }
                    });
                  }}
                >
                  Apply template
                </ctx.ui.Button>
              </div>
            </ctx.ui.SettingsRow>
            <Show when={showJson()}>
              <div style={{ padding: "8px 16px" }}>
                <ctx.ui.Code
                  language="json"
                  content={JSON.stringify(toSrtSettingsJson(draft()), null, 2)}
                />
              </div>
            </Show>
          </Show>
          <Show when={logsExpanded()}>
            <ServerLogsPanel
              serverName={props.server.name}
              logs={logs()}
              filter={logFilter()}
              query={logQuery()}
              onFilterChange={(next) => {
                setLogFilter(next);
                void loadLogs(next);
              }}
              onQueryChange={setLogQuery}
              onRefresh={() => void loadLogs()}
              onClear={() => void clearLogs()}
            />
          </Show>
        </>
      );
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
              <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  icon="open-file"
                  disabled={!status().configPath}
                  onClick={() => void openConfigFile()}
                >
                  Open mcp-sandbox.json
                </ctx.ui.Button>
              </div>
            }
          >
            <Show when={status().configError}>
              <ctx.ui.SettingsRow
                title="Configuration error (fail-closed active)"
                description={status().configError}
              />
            </Show>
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
              title="Template configuration"
              description={`${templateDraft().network.allowedDomains.length} domain(s) · ${templateDraft().filesystem.allowRead.length} allowRead · ${templateDraft().filesystem.allowWrite.length} allowWrite`}
            >
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon={templateExpanded() ? "chevron-down" : "chevron-right"}
                onClick={() => setTemplateExpanded((prev) => !prev)}
              >
                {templateExpanded() ? "Collapse" : "Configure"}
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
            <Show when={templateExpanded()}>
              <ctx.ui.SettingsRow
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
                        onClick={() => {
                          void runAction(`load ${preset.id} preset`, () =>
                            rpc().applyPresetToTemplate(
                              { presetId: preset.id as PresetId },
                              rpcOptions(),
                            ),
                          ).then((ok) => {
                            if (ok) setTemplateDirty(false);
                          });
                        }}
                      >
                        {preset.id}
                      </ctx.ui.Button>
                    )}
                  </For>
                </div>
              </ctx.ui.SettingsRow>
              <ProfileEditor
                profile={templateDraft()}
                onChange={(next) => {
                  setTemplateDirty(true);
                  setTemplateDraft(next);
                }}
              />
              <ctx.ui.SettingsRow
                title="Save template"
                description="Save changes to the default template (existing customized servers keep their own rules until you apply the template)."
              >
                <div style={{ display: "flex", gap: "8px" }}>
                  <ctx.ui.Button
                    variant="contrast"
                    disabled={busy()}
                    onClick={() => {
                      void runAction("save template", () =>
                        rpc().updateTemplate({ template: templateDraft() }, rpcOptions()),
                      ).then((ok) => {
                        if (ok) setTemplateDirty(false);
                      });
                    }}
                  >
                    Save template
                  </ctx.ui.Button>
                </div>
              </ctx.ui.SettingsRow>
            </Show>
          </ctx.ui.SettingsSection>

          <ctx.ui.SettingsSection title="Local MCP Servers">
            <Show
              when={localServers().length > 0}
              fallback={
                <ctx.ui.SettingsRow
                  id="servers"
                  title="No local MCP servers configured"
                  description="Add local MCP servers in opencode.json to manage their sandboxes here."
                />
              }
            >
              <For each={localServers()}>
                {(server, idx) => <LocalServerRow server={server} isFirst={idx() === 0} />}
              </For>
            </Show>
          </ctx.ui.SettingsSection>

          <Show when={remoteServers().length > 0}>
            <ctx.ui.SettingsSection title="Remote MCP Servers">
              <ctx.ui.SettingsRow
                title={`${remoteServers().length} remote server(s)`}
                description="Remote MCP servers run over HTTP/SSE and cannot be sandboxed locally."
              >
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  icon={remoteExpanded() ? "chevron-down" : "chevron-right"}
                  onClick={() => setRemoteExpanded((prev) => !prev)}
                >
                  {remoteExpanded() ? "Hide" : "Show"}
                </ctx.ui.Button>
              </ctx.ui.SettingsRow>
              <Show when={remoteExpanded()}>
                <For each={remoteServers()}>
                  {(server) => (
                    <ctx.ui.SettingsRow
                      title={server.name}
                      description={`${server.url ?? "HTTP/SSE"} · ${server.runtimeStatus}`}
                    >
                      <span style={{ "font-size": "12px", opacity: 0.65 }}>
                        Not sandboxable
                      </span>
                    </ctx.ui.SettingsRow>
                  )}
                </For>
              </Show>
            </ctx.ui.SettingsSection>
          </Show>

          <ctx.ui.SettingsSection title="Links">
            <ctx.ui.SettingsRow
              title="GitHub repository"
              description="Source code, releases, and documentation."
            >
              <ctx.ui.Button
                variant="neutral"
                icon="github"
                onClick={() =>
                  void ctx.system.openExternal(
                    "https://github.com/bramvanoploo/opencode-mcp-sandbox",
                  )
                }
              >
                Open GitHub
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
            <ctx.ui.SettingsRow
              title="Issue tracker"
              description="Report bugs or request new features."
            >
              <ctx.ui.Button
                variant="neutral"
                icon="circle-exclamation"
                onClick={() =>
                  void ctx.system.openExternal(
                    "https://github.com/bramvanoploo/opencode-mcp-sandbox/issues",
                  )
                }
              >
                Open Issues
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
            <ctx.ui.SettingsRow
              title="npm package"
              description="Published @bramvanoploo/opencode-mcp-sandbox package on npmjs."
            >
              <ctx.ui.Button
                variant="neutral"
                icon="cube"
                onClick={() =>
                  void ctx.system.openExternal(
                    "https://www.npmjs.com/package/@bramvanoploo/opencode-mcp-sandbox",
                  )
                }
              >
                Open npm
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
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
        void runAction("apply template to all local servers", () =>
          rpc().applyTemplateToAll({}, rpcOptions()),
        ),
    });
  },
});
