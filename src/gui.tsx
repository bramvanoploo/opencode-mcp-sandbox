import {
  Command,
  ComposerPill,
  Plugin,
  SettingsPage,
  Style,
  TitlebarItem,
  type ComposerPillRow,
  type ComposerPillTone,
  type IconName,
} from "@opencode/plugin/gui";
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
  getOutdatedPlugins,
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
  showBubble: true,
  showHeaderButton: true,
  blockRemoteByDefault: false,
  blockAllByDefault: false,
  template: createDefaultTemplate(),
  servers: [],
  localCount: 0,
  sandboxedCount: 0,
  remoteCount: 0,
  blockedCount: 0,
  companions: [],
};

const LOG_FILTERS: readonly SandboxLogFilter[] = ["all", "allowed", "blocked"];

const MCP_SANDBOX_LINKS: ReadonlyArray<{
  title: string;
  description: string;
  icon: IconName;
  label: string;
  url: string;
}> = [
  {
    title: "GitHub repository",
    description: "Source code, releases, and documentation.",
    icon: "github",
    label: "Open GitHub",
    url: "https://github.com/bramvanoploo/opencode-mcp-sandbox",
  },
  {
    title: "Issue tracker",
    description: "Report bugs or request new features.",
    icon: "circle-exclamation",
    label: "Open Issues",
    url: "https://github.com/bramvanoploo/opencode-mcp-sandbox/issues",
  },
  {
    title: "npm package",
    description: "Published @bramvanoploo/opencode-mcp-sandbox package on npmjs.",
    icon: "cube",
    label: "Open npm",
    url: "https://www.npmjs.com/package/@bramvanoploo/opencode-mcp-sandbox",
  },
];

const STATUS_COLORS = {
  danger: "#d0605e",
  safe: "#3f8f5b",
  caution: "#c28a2b",
  info: "#8a99ad",
} as const;

const ACTIVITY_OUTCOME_STYLES = {
  blocked: { bg: "rgba(185, 74, 72, 0.08)", border: "rgba(185, 74, 72, 0.25)", badge: STATUS_COLORS.danger },
  allowed: { bg: "rgba(63, 143, 91, 0.08)", border: "rgba(63, 143, 91, 0.25)", badge: STATUS_COLORS.safe },
  info: { bg: "rgba(130, 145, 165, 0.07)", border: "rgba(130, 145, 165, 0.22)", badge: STATUS_COLORS.info },
} as const;

const SEGMENT_TONES = {
  safe: { bg: "rgba(63, 143, 91, 0.16)", border: "rgba(63, 143, 91, 0.55)", color: STATUS_COLORS.safe },
  caution: { bg: "rgba(194, 138, 43, 0.16)", border: "rgba(194, 138, 43, 0.55)", color: STATUS_COLORS.caution },
  open: { bg: "rgba(185, 74, 72, 0.16)", border: "rgba(185, 74, 72, 0.55)", color: STATUS_COLORS.danger },
  neutral: { bg: "var(--surface-raised-base)", border: "var(--border-strong-base)", color: "inherit" },
} as const;

const BADGE_TONES = {
  danger: { color: STATUS_COLORS.danger, bg: "rgba(185, 74, 72, 0.14)", border: "rgba(185, 74, 72, 0.35)" },
  safe: { color: STATUS_COLORS.safe, bg: "rgba(63, 143, 91, 0.14)", border: "rgba(63, 143, 91, 0.35)" },
  caution: { color: STATUS_COLORS.caution, bg: "rgba(194, 138, 43, 0.14)", border: "rgba(194, 138, 43, 0.35)" },
} as const;

type BadgeTone = keyof typeof BADGE_TONES;

const CARD_CONTAINER_STYLE = {
  padding: "10px",
  "border-radius": "8px",
  border: "1px solid var(--border-weak-base)",
  background: "var(--surface-base)",
} as const;

const ROW_CARD_STYLE = {
  ...CARD_CONTAINER_STYLE,
  display: "flex",
  "justify-content": "space-between",
  "align-items": "center",
  gap: "12px",
  "flex-wrap": "wrap",
} as const;

function StatusBadge(props: { tone: BadgeTone; label: string }) {
  const palette = () => BADGE_TONES[props.tone];
  return (
    <span
      style={{
        "font-size": "11px",
        padding: "2px 7px",
        "border-radius": "999px",
        color: palette().color,
        background: palette().bg,
        border: `1px solid ${palette().border}`,
        "font-weight": 600,
      }}
    >
      {props.label}
    </span>
  );
}

type SegmentTone = keyof typeof SEGMENT_TONES;

function SegmentedControl<T extends string>(props: {
  value: T;
  disabled?: boolean;
  options: readonly { value: T; label: string; tone?: SegmentTone }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      style={{
        display: "inline-flex",
        gap: "4px",
        padding: "2px",
        "border-radius": "8px",
        border: "1px solid var(--border-weak-base)",
        background: "var(--surface-base)",
      }}
    >
      <For each={props.options}>
        {(opt) => {
          const active = () => props.value === opt.value;
          const t = SEGMENT_TONES[opt.tone ?? "neutral"];
          return (
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => {
                if (!active()) props.onChange(opt.value);
              }}
              style={{
                padding: "4px 10px",
                "border-radius": "6px",
                "font-size": "12px",
                border: active() ? `1px solid ${t.border}` : "1px solid transparent",
                background: active() ? t.bg : "transparent",
                color: active() ? t.color : "inherit",
                opacity: active() ? 1 : 0.75,
                "font-weight": active() ? 600 : 400,
                cursor: props.disabled ? "default" : "pointer",
              }}
            >
              {opt.label}
            </button>
          );
        }}
      </For>
    </div>
  );
}

function SettingRow(props: {
  id?: string;
  title: string;
  description?: string;
  children?: unknown;
}) {
  return (
    <div
      id={props.id}
      style={{
        display: "flex",
        "justify-content": "space-between",
        "align-items": "center",
        "font-size": "13px",
        gap: "12px",
        "flex-wrap": "wrap",
      }}
    >
      <div style={{ flex: "1 1 240px" }}>
        <div>{props.title}</div>
        <Show when={props.description}>
          <div style={{ "font-size": "12px", opacity: 0.75 }}>{props.description}</div>
        </Show>
      </div>
      <Show when={props.children !== undefined}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
          {props.children as never}
        </div>
      </Show>
    </div>
  );
}

const TITLEBAR_PILL_CSS = `
button[aria-label^="MCP Sandbox active"],
button[aria-label^="MCP Sandbox active"] *,
button[title^="MCP Sandbox active"],
button[title^="MCP Sandbox active"] * {
  color: #3f8f5b !important;
}
button[aria-label^="MCP Sandbox active"],
button[title^="MCP Sandbox active"] {
  background-color: rgba(63, 143, 91, 0.12) !important;
  border-color: rgba(63, 143, 91, 0.28) !important;
}
button[aria-label^="MCP Sandbox active"]:hover,
button[title^="MCP Sandbox active"]:hover {
  background-color: rgba(63, 143, 91, 0.20) !important;
}
button[aria-label^="MCP Sandbox partial"],
button[aria-label^="MCP Sandbox partial"] *,
button[title^="MCP Sandbox partial"],
button[title^="MCP Sandbox partial"] * {
  color: #c28a2b !important;
}
button[aria-label^="MCP Sandbox partial"],
button[title^="MCP Sandbox partial"] {
  background-color: rgba(194, 138, 43, 0.12) !important;
  border-color: rgba(194, 138, 43, 0.28) !important;
}
button[aria-label^="MCP Sandbox partial"]:hover,
button[title^="MCP Sandbox partial"]:hover {
  background-color: rgba(194, 138, 43, 0.20) !important;
}
button[aria-label^="MCP Sandbox off"],
button[aria-label^="MCP Sandbox off"] *,
button[title^="MCP Sandbox off"],
button[title^="MCP Sandbox off"] * {
  color: #b94a48 !important;
}
button[aria-label^="MCP Sandbox off"],
button[title^="MCP Sandbox off"] {
  background-color: rgba(185, 74, 72, 0.12) !important;
  border-color: rgba(185, 74, 72, 0.28) !important;
}
button[aria-label^="MCP Sandbox off"]:hover,
button[title^="MCP Sandbox off"]:hover {
  background-color: rgba(185, 74, 72, 0.20) !important;
}
`;

type SandboxUiState = "unavailable" | "empty" | "off" | "partial" | "active";

function classifySandboxState(
  srtAvailable: boolean,
  localCount: number,
  sandboxedCount: number,
): SandboxUiState {
  if (!srtAvailable) return "unavailable";
  if (localCount === 0) return "empty";
  if (sandboxedCount === 0) return "off";
  if (sandboxedCount === localCount) return "active";
  return "partial";
}

function pillSummary(
  current: McpSandboxStatusPayload,
  localCount: number,
  sandboxedCount: number,
): { label: string; tone?: ComposerPillTone; icon: IconName; title: string } {
  switch (classifySandboxState(current.srtAvailable, localCount, sandboxedCount)) {
    case "unavailable":
      return {
        label: "MCP Sandbox unavailable",
        tone: "danger",
        icon: "warning",
        title: "MCP Sandbox — srt runner unavailable",
      };
    case "empty":
      return {
        label: "MCP Sandbox",
        icon: "mcp",
        title: "MCP Sandbox — no local servers configured",
      };
    case "off":
      return {
        label: "MCP Sandbox (off)",
        tone: "danger",
        icon: "mcp",
        title: `MCP Sandbox (0/${localCount} local sandboxed)`,
      };
    case "partial":
    case "active":
      return {
        label: `MCP Sandbox (${sandboxedCount}/${localCount})`,
        tone: sandboxedCount === localCount ? "success" : "warning",
        icon: "mcp",
        title: `MCP Sandbox (${sandboxedCount}/${localCount} local sandboxed)`,
      };
  }
}

function titlebarSummary(
  current: McpSandboxStatusPayload,
): { label: string; title: string; anySandboxed: boolean } {
  const { localCount, sandboxedCount } = current;
  const anySandboxed = sandboxedCount > 0;
  const label = localCount > 0 ? `MCP ${sandboxedCount}/${localCount}` : "MCP";
  switch (classifySandboxState(current.srtAvailable, localCount, sandboxedCount)) {
    case "unavailable":
      return { label, title: "MCP Sandbox off — srt runner unavailable", anySandboxed };
    case "empty":
      return { label, title: "MCP Sandbox off — no local servers configured", anySandboxed };
    case "active":
      return {
        label,
        title: `MCP Sandbox active (${sandboxedCount}/${localCount} local — click to unsandbox all)`,
        anySandboxed,
      };
    case "partial":
      return {
        label,
        title: `MCP Sandbox partial (${sandboxedCount}/${localCount} local — click to unsandbox all)`,
        anySandboxed,
      };
    case "off":
      return {
        label,
        title: `MCP Sandbox off (0/${localCount} local — click to sandbox all)`,
        anySandboxed,
      };
  }
}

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
    const companions = () => status().companions ?? [];
    const missingCompanions = () => companions().filter((c) => !c.installed);
    const outdatedPlugins = () => getOutdatedPlugins(status());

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
        <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "margin-top": "4px" }}>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
          <SettingRow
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
          </SettingRow>
        </div>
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
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "8px",
            "margin-top": "8px",
            "padding-top": "8px",
            "border-top": "1px solid var(--border-weak-base)",
          }}
        >
          <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
            <div>
              <div style={{ "font-weight": 600, "font-size": "13px" }}>{`Sandbox logs: ${props.serverName}`}</div>
              <div style={{ "font-size": "12px", opacity: 0.75 }}>
                {props.logs
                  ? `${props.logs.allowedCount} allowed · ${props.logs.blockedCount} blocked · ${Math.ceil(props.logs.sizeBytes / 1024)} KB`
                  : "Loading sandbox history..."}
              </div>
            </div>
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
              <input
                type="text"
                placeholder="Filter by keyword..."
                value={props.query}
                onInput={(e) => props.onQueryChange(e.currentTarget.value)}
                style={{
                  "min-width": "150px",
                  padding: "4px 8px",
                  "border-radius": "6px",
                  border: "1px solid var(--border-weak-base)",
                  "font-size": "12px",
                }}
              />
              <SegmentedControl
                value={props.filter}
                options={[
                  { value: "all", label: "All" },
                  { value: "allowed", label: "Allowed", tone: "safe" },
                  { value: "blocked", label: "Blocked", tone: "open" },
                ]}
                onChange={props.onFilterChange}
              />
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
          </div>
          <div
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
              "max-height": "220px",
              overflow: "auto",
              "font-family": "monospace",
              "font-size": "11px",
            }}
          >
            <Show
              when={filteredEntries().length > 0}
              fallback={<div style={{ opacity: 0.65 }}>{formattedText()}</div>}
            >
              <For each={filteredEntries()}>
                {(entry) => {
                  const outStyle =
                    entry.kind === "blocked"
                      ? ACTIVITY_OUTCOME_STYLES.blocked
                      : entry.kind === "allowed"
                        ? ACTIVITY_OUTCOME_STYLES.allowed
                        : ACTIVITY_OUTCOME_STYLES.info;
                  return (
                    <div
                      style={{
                        padding: "4px 8px",
                        "border-radius": "6px",
                        background: outStyle.bg,
                        border: `1px solid ${outStyle.border}`,
                        "border-left": `3px solid ${outStyle.badge}`,
                      }}
                    >
                      <strong style={{ color: outStyle.badge }}>[{entry.kind}]</strong>{" "}
                      <span>{formatSandboxLogEntry(entry)}</span>
                    </div>
                  );
                }}
              </For>
            </Show>
          </div>
        </div>
      );
    };

    const ServerAccessButtons = (btnProps: { name: string; blocked?: boolean }) => {
      const [confirmUninstall, setConfirmUninstall] = createSignal(false);
      return (
        <>
          <ctx.ui.Tooltip value={btnProps.blocked ? "Unblock" : "Block"}>
            <ctx.ui.IconButton
              icon="circle-ban-sign"
              label={btnProps.blocked ? "Unblock" : "Block"}
              variant="neutral"
              size="small"
              pressed={Boolean(btnProps.blocked)}
              disabled={busy()}
              onClick={() =>
                void runAction(
                  btnProps.blocked ? `unblock ${btnProps.name}` : `block ${btnProps.name}`,
                  () =>
                    rpc().blockServer(
                      { name: btnProps.name, blocked: !btnProps.blocked },
                      rpcOptions(),
                    ),
                )
              }
            />
          </ctx.ui.Tooltip>
          <Show
            when={confirmUninstall()}
            fallback={
              <ctx.ui.Tooltip value="Uninstall">
                <ctx.ui.IconButton
                  icon="trash"
                  label="Uninstall"
                  variant="neutral"
                  size="small"
                  disabled={busy()}
                  onClick={() => setConfirmUninstall(true)}
                />
              </ctx.ui.Tooltip>
            }
          >
            <ctx.ui.Button
              variant="danger"
              size="small"
              disabled={busy()}
              onClick={() => {
                setConfirmUninstall(false);
                void runAction(`uninstall ${btnProps.name}`, () =>
                  rpc().uninstallServer({ name: btnProps.name }, rpcOptions()),
                );
              }}
            >
              Confirm uninstall
            </ctx.ui.Button>
            <ctx.ui.Button
              variant="neutral"
              size="small"
              disabled={busy()}
              onClick={() => setConfirmUninstall(false)}
            >
              Cancel
            </ctx.ui.Button>
          </Show>
        </>
      );
    };

    const LocalServerRow = (props: { name: string; isFirst: boolean }) => {
      const server = () => localServers().find((s) => s.name === props.name);
      const [expanded, setExpanded] = createSignal(false);
      const [draft, setDraft] = createSignal<SrtProfileConfig>(
        cloneProfile(server()?.config ?? status().template),
      );
      const [dirty, setDirty] = createSignal(false);
      const [showJson, setShowJson] = createSignal(false);
      const [logsExpanded, setLogsExpanded] = createSignal(false);
      const [logs, setLogs] = createSignal<ServerLogsPayload | undefined>(undefined);
      const [logFilter, setLogFilter] = createSignal<SandboxLogFilter>("all");
      const [logQuery, setLogQuery] = createSignal("");

      createEffect(() => {
        const latest = server()?.config;
        if (latest && !dirty()) {
          setDraft(cloneProfile(latest));
        }
      });

      const isDefault = () => {
        const current = server();
        return Boolean(current && !dirty() && profilesEqual(current.config, status().template));
      };

      const loadLogs = async (filter: SandboxLogFilter = logFilter()) => {
        try {
          const raw = await rpc().getServerLogs(
            { name: props.name, filter, limit: 150 },
            rpcOptions(),
          );
          if (ctx.signal.aborted || !isRecord(raw)) return;
          setLogs(raw as unknown as ServerLogsPayload);
        } catch (error) {
          showToast("error", `Failed to load logs for ${props.name}: ${formatRpcError(error)}`);
        }
      };

      const clearLogs = async () => {
        try {
          const raw = await rpc().clearServerLogs({ name: props.name }, rpcOptions());
          if (ctx.signal.aborted) return;
          const msg = isRecord(raw) && typeof raw.message === "string" ? raw.message : "Logs cleared";
          showToast("success", msg);
          await loadLogs();
        } catch (error) {
          showToast("error", `Failed to clear logs for ${props.name}: ${formatRpcError(error)}`);
        }
      };

      return (
        <Show when={server()}>
          {(current) => {
            const badge = (): { label: string; tone: BadgeTone } =>
              current().blocked
                ? { label: "BLOCKED", tone: "danger" }
                : current().sandboxEnabled
                  ? { label: isDefault() ? "Sandboxed (Default)" : "Sandboxed (Modified)", tone: "safe" }
                  : { label: isDefault() ? "Off (Default)" : "Off (Modified)", tone: "caution" };

            return (
              <div
                id={props.isFirst ? "servers" : undefined}
                style={{
                  ...CARD_CONTAINER_STYLE,
                  display: "flex",
                  "flex-direction": "column",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    "justify-content": "space-between",
                    "align-items": "center",
                    gap: "12px",
                    "flex-wrap": "wrap",
                  }}
                >
                  <div style={{ flex: "1 1 240px" }}>
                    <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                      <strong style={{ "font-size": "13px" }}>{props.name}</strong>
                      <StatusBadge tone={badge().tone} label={badge().label} />
                    </div>
                    <div style={{ "font-size": "12px", opacity: 0.75, "margin-top": "3px" }}>
                      {`${current().command ? current().command!.join(" ") : "local command"} · ${current().runtimeStatus}`}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                    <ServerAccessButtons name={props.name} blocked={current().blocked} />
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
                      label={`Sandbox ${props.name}`}
                      hideLabel
                      checked={current().sandboxEnabled}
                      disabled={busy() || !status().srtAvailable || current().blocked === true}
                      onChange={(checked) => {
                        void runAction(`toggle ${props.name}`, () =>
                          rpc().toggleServer({ name: props.name, enabled: checked }, rpcOptions()),
                        ).then((ok) => {
                          if (ok && logsExpanded()) void loadLogs();
                        });
                      }}
                    />
                  </div>
                </div>
                <Show when={expanded()}>
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "10px",
                      "padding-top": "8px",
                      "border-top": "1px solid var(--border-weak-base)",
                    }}
                  >
                    <ProfileEditor
                      profile={draft()}
                      onChange={(next) => {
                        setDirty(true);
                        setDraft(next);
                      }}
                    />
                    <SettingRow
                      title={`Actions for ${props.name}`}
                      description="Save this server's customized rules and reload MCP, or preview the user rules JSON (mandatory protected paths are added on write)."
                    >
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
                          void runAction(`apply template for ${props.name}`, () =>
                            rpc().updateServerConfig(
                              {
                                name: props.name,
                                config: draft(),
                                enabled: current().sandboxEnabled,
                              },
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
                    </SettingRow>
                    <Show when={showJson()}>
                      <ctx.ui.Code
                        language="json"
                        content={JSON.stringify(toSrtSettingsJson(draft()), null, 2)}
                      />
                    </Show>
                  </div>
                </Show>
                <Show when={logsExpanded()}>
                  <ServerLogsPanel
                    serverName={props.name}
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
              </div>
            );
          }}
        </Show>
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
        <div style={{ display: "flex", "flex-direction": "column", gap: "16px", padding: "12px 0" }}>
          {/* Overview & Quick Actions */}
          <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px", display: "flex", "flex-direction": "column", gap: "10px" }}>
            <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
              <div>
                <div style={{ "font-weight": 600, "font-size": "14px" }}>MCP Sandbox</div>
                <div style={{ "font-size": "12px", opacity: 0.75 }}>
                  Wrap local MCP servers with Anthropic Sandbox Runtime (srt). Remote MCP servers cannot be sandboxed.
                </div>
              </div>
              <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
                <ctx.ui.Button
                  variant="neutral"
                  size="small"
                  icon="open-file"
                  disabled={!status().configPath}
                  onClick={() => void openConfigFile()}
                >
                  Open mcp-sandbox.json
                </ctx.ui.Button>
                <ctx.ui.Button
                  variant="neutral"
                  icon="refresh"
                  disabled={busy()}
                  onClick={() => void refreshStatus(true)}
                >
                  Refresh
                </ctx.ui.Button>
              </div>
            </div>

            <Show when={status().configError}>
              <div
                style={{
                  "font-size": "12px",
                  padding: "8px 10px",
                  "border-radius": "6px",
                  background: ACTIVITY_OUTCOME_STYLES.blocked.bg,
                  border: `1px solid ${ACTIVITY_OUTCOME_STYLES.blocked.border}`,
                  "border-left": `3px solid ${STATUS_COLORS.danger}`,
                }}
              >
                <strong style={{ color: STATUS_COLORS.danger }}>Configuration error (fail-closed active):</strong>{" "}
                {status().configError}
              </div>
            </Show>

            <SettingRow
              id="show-bubble"
              title="Show prompt bubble"
              description="Show the MCP Sandbox bubble above the prompt input to quickly toggle local server sandboxes."
            >
              <ctx.ui.Switch
                label="Show prompt bubble"
                hideLabel
                checked={status().showBubble}
                disabled={busy()}
                onChange={(checked) =>
                  void runAction(checked ? "show prompt bubble" : "hide prompt bubble", () =>
                    rpc().setShowBubble({ show: checked }, rpcOptions()),
                  )
                }
              />
            </SettingRow>

            <SettingRow
              id="show-header-button"
              title="Show header toggle button"
              description="Show the MCP Sandbox toggle button in the window header to sandbox or unsandbox all local servers."
            >
              <ctx.ui.Switch
                label="Show header toggle button"
                hideLabel
                checked={status().showHeaderButton}
                disabled={busy()}
                onChange={(checked) =>
                  void runAction(
                    checked ? "show header toggle button" : "hide header toggle button",
                    () => rpc().setShowHeaderButton({ show: checked }, rpcOptions()),
                  )
                }
              />
            </SettingRow>

            <SettingRow
              id="block-remote-default"
              title="Block remote MCP servers by default"
              description="Remove un-allowlisted remote HTTP/SSE MCP servers from OpenCode and block their tool calls."
            >
              <ctx.ui.Switch
                label="Block remote MCP servers by default"
                hideLabel
                checked={status().blockRemoteByDefault === true}
                disabled={busy()}
                onChange={(checked) =>
                  void runAction(
                    checked ? "enable default remote blocking" : "disable default remote blocking",
                    () => rpc().setBlockRemoteByDefault({ block: checked }, rpcOptions()),
                  )
                }
              />
            </SettingRow>

            <SettingRow
              id="block-everything"
              title={`Server access (${status().blockedCount ?? 0} blocked)`}
              description="Block all local & remote MCP servers (including inside batch tool calls) or unblock all."
            >
              <ctx.ui.Button
                variant="danger"
                disabled={busy() || status().servers.length === 0}
                onClick={() =>
                  void runAction("block all MCP servers", () => rpc().blockAll({}, rpcOptions()))
                }
              >
                Block everything
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="neutral"
                disabled={busy() || (status().blockedCount ?? 0) === 0}
                onClick={() =>
                  void runAction("unblock all MCP servers", () =>
                    rpc().unblockAll({}, rpcOptions()),
                  )
                }
              >
                Unblock all
              </ctx.ui.Button>
            </SettingRow>

            <SettingRow
              id="bulk-actions"
              title={`Local MCP servers (${status().sandboxedCount}/${status().localCount} sandboxed)`}
              description={
                status().remoteCount > 0
                  ? `${status().remoteCount} remote server(s) detected — remote servers cannot be sandboxed with srt, but can be blocked or uninstalled below.`
                  : "Apply or remove srt sandboxing across all configured local MCP servers."
              }
            >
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
            </SettingRow>
          </div>

          {/* Companion Sandboxes */}
          <Show when={companions().length > 0}>
            <div
              style={{
                border:
                  missingCompanions().length > 0
                    ? "1px solid rgba(194, 138, 43, 0.45)"
                    : "1px solid var(--border-weak-base)",
                background:
                  missingCompanions().length > 0
                    ? "rgba(194, 138, 43, 0.06)"
                    : "transparent",
                "border-radius": "10px",
                padding: "14px",
                display: "flex",
                "flex-direction": "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
                <div>
                  <div style={{ "font-weight": 600, "font-size": "14px" }}>
                    Companion Sandbox Plugins
                  </div>
                  <div style={{ "font-size": "12px", opacity: 0.85, "margin-top": "2px" }}>
                    <Show
                      when={missingCompanions().length > 0}
                      fallback="Both opencode-sandbox and opencode-leak-guard are installed alongside opencode-mcp-sandbox."
                    >
                      <strong>Strongly recommended:</strong> opencode-mcp-sandbox isolates MCP server processes, but it does not sandbox built-in file/shell tools or block websearch, redirect, and LLM secret leaks. Install these companion plugins for full control over what the agent and its tools can and cannot do.
                    </Show>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                  <ctx.ui.Button
                    variant="neutral"
                    size="small"
                    disabled={busy()}
                    onClick={() =>
                      void runAction("check for plugin updates", async () => {
                        const next = (await rpc().checkUpdates({}, rpcOptions())) as McpSandboxStatusPayload;
                        const count = getOutdatedPlugins(next).length;
                        return {
                          ok: true,
                          message:
                            count > 0
                              ? `${count} plugin update(s) available.`
                              : "All installed security plugins are up to date.",
                          status: next,
                        };
                      })
                    }
                  >
                    Check Updates
                  </ctx.ui.Button>
                  <Show when={status().selfUpdate?.updateAvailable}>
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction("update opencode-mcp-sandbox", () =>
                          rpc().updatePlugin({ id: "opencode-mcp-sandbox" }, rpcOptions()),
                        )
                      }
                    >
                      Update MCP Sandbox (v{status().selfUpdate?.latestVersion})
                    </ctx.ui.Button>
                  </Show>
                  <Show when={outdatedPlugins().length > 1}>
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction("update all security plugins", () =>
                          rpc().updatePlugin({ id: "all" }, rpcOptions()),
                        )
                      }
                    >
                      Update All
                    </ctx.ui.Button>
                  </Show>
                  <Show when={missingCompanions().length > 1}>
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy()}
                      onClick={() =>
                        void runAction("install companion plugins", () =>
                          rpc().installCompanion({ id: "all" }, rpcOptions()),
                        )
                      }
                    >
                      Install Both
                    </ctx.ui.Button>
                  </Show>
                </div>
              </div>

              <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                <For each={companions()}>
                  {(comp) => {
                    const badge = (): { label: string; tone: BadgeTone } =>
                      comp.failedError
                        ? { label: "Failed", tone: "danger" }
                        : comp.pendingRestart
                          ? { label: "Restart OpenCode", tone: "caution" }
                          : comp.installed
                            ? { label: "Installed", tone: "safe" }
                            : { label: "Not installed", tone: "caution" };

                    return (
                      <div style={ROW_CARD_STYLE}>
                        <div style={{ flex: "1 1 260px" }}>
                          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                            <strong style={{ "font-size": "13px" }}>{comp.title}</strong>
                            <StatusBadge tone={badge().tone} label={badge().label} />
                          </div>
                          <div style={{ "font-size": "12px", opacity: 0.8, "margin-top": "3px" }}>
                            {comp.installed ? comp.summary : comp.recommendation}
                          </div>
                          <Show when={comp.failedError}>
                            <div style={{ "font-size": "11px", color: STATUS_COLORS.danger, "margin-top": "3px" }}>
                              {comp.failedError}
                            </div>
                          </Show>
                        </div>

                        <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                          <Show when={comp.updateAvailable && comp.latestVersion}>
                            <ctx.ui.Button
                              variant="contrast"
                              size="small"
                              disabled={busy()}
                              onClick={() =>
                                void runAction(`update ${comp.title}`, () =>
                                  rpc().updatePlugin({ id: comp.id }, rpcOptions()),
                                )
                              }
                            >
                              Update to v{comp.latestVersion}
                            </ctx.ui.Button>
                          </Show>
                          <ctx.ui.Button
                            variant="neutral"
                            size="small"
                            icon="github"
                            onClick={() => void ctx.system.openExternal(comp.repoUrl)}
                          >
                            GitHub
                          </ctx.ui.Button>
                          <ctx.ui.Button
                            variant="neutral"
                            size="small"
                            icon="cube"
                            onClick={() => void ctx.system.openExternal(comp.npmUrl)}
                          >
                            npm
                          </ctx.ui.Button>
                          <Show when={!comp.installed}>
                            <ctx.ui.Button
                              variant="contrast"
                              size="small"
                              disabled={busy()}
                              onClick={() =>
                                void runAction(`install ${comp.title}`, () =>
                                  rpc().installCompanion({ id: comp.id }, rpcOptions()),
                                )
                              }
                            >
                              Install {comp.title}
                            </ctx.ui.Button>
                          </Show>
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>

          {/* Default Template */}
          <div
            id="template"
            style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px", display: "flex", "flex-direction": "column", gap: "10px" }}
          >
            <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
              <button
                type="button"
                onClick={() => setTemplateExpanded((prev) => !prev)}
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "8px",
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  color: "inherit",
                  "text-align": "left",
                  cursor: "pointer",
                }}
              >
                <span style={{ "font-size": "12px", opacity: 0.75 }}>{templateExpanded() ? "▾" : "▸"}</span>
                <div>
                  <div style={{ "font-weight": 600, "font-size": "14px" }}>Default Template</div>
                  <div style={{ "font-size": "12px", opacity: 0.75 }}>
                    {`${templateDraft().network.allowedDomains.length} domain(s) · ${templateDraft().filesystem.allowRead.length} allowRead · ${templateDraft().filesystem.allowWrite.length} allowWrite`}
                  </div>
                </div>
              </button>
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon={templateExpanded() ? "chevron-down" : "chevron-right"}
                onClick={() => setTemplateExpanded((prev) => !prev)}
              >
                {templateExpanded() ? "Collapse" : "Configure"}
              </ctx.ui.Button>
            </div>

            <Show when={templateExpanded()}>
              <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center" }}>
                <span style={{ "font-size": "12px", opacity: 0.75 }}>Presets:</span>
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
              <ProfileEditor
                profile={templateDraft()}
                onChange={(next) => {
                  setTemplateDirty(true);
                  setTemplateDraft(next);
                }}
              />
              <SettingRow
                title="Save template"
                description="Save changes to the default template (existing customized servers keep their own rules until you apply the template)."
              >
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
              </SettingRow>
            </Show>
          </div>

          {/* Local MCP Servers */}
          <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px", display: "flex", "flex-direction": "column", gap: "10px" }}>
            <div style={{ "font-weight": 600, "font-size": "14px" }}>Local MCP Servers</div>
            <Show
              when={localServers().length > 0}
              fallback={
                <div id="servers" style={{ "font-size": "12px", opacity: 0.75 }}>
                  No local MCP servers configured. Add local MCP servers in opencode.json to manage their sandboxes here.
                </div>
              }
            >
              <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                <For each={localServers().map((s) => s.name)}>
                  {(name, idx) => <LocalServerRow name={name} isFirst={idx() === 0} />}
                </For>
              </div>
            </Show>
          </div>

          {/* Remote MCP Servers */}
          <Show when={remoteServers().length > 0}>
            <div style={{ border: "1px solid var(--border-weak-base)", "border-radius": "10px", padding: "14px", display: "flex", "flex-direction": "column", gap: "10px" }}>
              <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
                <button
                  type="button"
                  onClick={() => setRemoteExpanded((prev) => !prev)}
                  style={{
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    color: "inherit",
                    "text-align": "left",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ "font-size": "12px", opacity: 0.75 }}>{remoteExpanded() ? "▾" : "▸"}</span>
                  <div>
                    <div style={{ "font-weight": 600, "font-size": "14px" }}>
                      {`Remote MCP Servers (${remoteServers().length})`}
                    </div>
                    <div style={{ "font-size": "12px", opacity: 0.75 }}>
                      Remote MCP servers run over HTTP/SSE and cannot be sandboxed locally, but can be blocked or uninstalled.
                    </div>
                  </div>
                </button>
                <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
                  <ctx.ui.Button
                    variant="danger"
                    size="small"
                    disabled={busy()}
                    onClick={() =>
                      void runAction("block all remote MCP servers", () =>
                        rpc().blockAllRemote({}, rpcOptions()),
                      )
                    }
                  >
                    Block all remote
                  </ctx.ui.Button>
                  <ctx.ui.Button
                    variant="neutral"
                    size="small"
                    disabled={busy()}
                    onClick={() =>
                      void runAction("unblock all remote MCP servers", () =>
                        rpc().unblockAllRemote({}, rpcOptions()),
                      )
                    }
                  >
                    Unblock all remote
                  </ctx.ui.Button>
                </div>
              </div>
              <Show when={remoteExpanded()}>
                <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                  <For each={remoteServers()}>
                    {(server) => (
                      <div style={ROW_CARD_STYLE}>
                        <div style={{ flex: "1 1 240px" }}>
                          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                            <strong style={{ "font-size": "13px" }}>{server.name}</strong>
                            <Show when={server.blocked}>
                              <StatusBadge tone="danger" label="BLOCKED" />
                            </Show>
                          </div>
                          <div style={{ "font-size": "12px", opacity: 0.75, "margin-top": "3px" }}>
                            {`${server.url ?? "HTTP/SSE"} · ${server.runtimeStatus}`}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
                          <ServerAccessButtons name={server.name} blocked={server.blocked} />
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </Show>

          {/* Links */}
          <ctx.ui.SettingsSection title="Links">
            <For each={MCP_SANDBOX_LINKS}>
              {(link) => (
                <ctx.ui.SettingsRow title={link.title} description={link.description}>
                  <ctx.ui.Button
                    variant="neutral"
                    icon={link.icon}
                    onClick={() => void ctx.system.openExternal(link.url)}
                  >
                    {link.label}
                  </ctx.ui.Button>
                </ctx.ui.SettingsRow>
              )}
            </For>
          </ctx.ui.SettingsSection>
        </div>
      ),
    });

    ctx.add(ComposerPill, {
      id: "mcp-sandbox",
      show: (input) => {
        const current = status();
        if (current.showBubble === false) return undefined;
        const local = localServers();
        const sandboxedCount = local.filter((s) => s.sandboxEnabled).length;
        const directory = input.session?.directory ?? ctx.sessions.current()?.directory;
        const opts = directory ? { location: { directory } } : {};
        const meta = pillSummary(current, local.length, sandboxedCount);

        const serverRows: ComposerPillRow[] = local.map((server) => ({
          id: `toggle:${server.name}`,
          label: server.name,
          icon: server.blocked ? "circle-ban-sign" : server.sandboxEnabled ? "lock" : "circle-ban-sign",
          tone: server.blocked ? "warning" : server.sandboxEnabled ? "success" : "danger",
          detail: server.blocked
            ? "Blocked"
            : !current.srtAvailable
              ? "srt unavailable"
              : server.sandboxEnabled
                ? "Sandboxed"
                : "Off",
          ...(current.srtAvailable && !server.blocked
            ? {
                run: () =>
                  void runAction(`toggle ${server.name}`, () =>
                    rpc().toggleServer(
                      { name: server.name, enabled: !server.sandboxEnabled },
                      opts,
                    ),
                  ),
              }
            : {}),
        }));

        const bulkRows: ComposerPillRow[] =
          current.srtAvailable && local.length > 1
            ? [
                ...(sandboxedCount < local.length
                  ? [
                      {
                        id: "enable-all",
                        label: "Sandbox all local servers",
                        icon: "lock" as const,
                        tone: "success" as const,
                        run: () =>
                          void runAction("sandbox all local MCP servers", () =>
                            rpc().enableAllLocal({}, opts),
                          ),
                      },
                    ]
                  : []),
                ...(sandboxedCount > 0
                  ? [
                      {
                        id: "disable-all",
                        label: "Unsandbox all local servers",
                        icon: "warning" as const,
                        tone: "warning" as const,
                        run: () =>
                          void runAction("unsandbox all local MCP servers", () =>
                            rpc().disableAllLocal({}, opts),
                          ),
                      },
                    ]
                  : []),
              ]
            : [];

        const missing = (current.companions ?? []).filter((c) => !c.installed);
        return {
          icon: meta.icon,
          ...(meta.tone ? { tone: meta.tone } : {}),
          label: meta.label,
          title: meta.title,
          rows: [
            ...(missing.length > 0
              ? [
                  {
                    id: "companions-missing",
                    label: `Install ${missing.map((c) => c.title).join(" & ")}`,
                    icon: "warning" as const,
                    tone: "warning" as const,
                    run: () => ctx.layout.settings(ctx.id),
                  },
                ]
              : []),
            ...serverRows,
            ...bulkRows,
            {
              id: "settings",
              label: "MCP Sandbox settings...",
              icon: "settings-gear",
              run: () => ctx.layout.settings(ctx.id),
            },
          ],
        };
      },
    });

    ctx.add(Style, TITLEBAR_PILL_CSS);

    ctx.add(TitlebarItem, () => {
      const current = status();
      if (current.showHeaderButton === false) return undefined;
      const { label, title, anySandboxed } = titlebarSummary(current);

      return {
        id: "mcp-sandbox",
        label,
        title,
        icon: "mcp" as const,
        busy: busy(),
        pressed: anySandboxed,
        run:
          current.srtAvailable && current.localCount > 0
            ? () =>
                void runAction(
                  anySandboxed
                    ? "unsandbox all local MCP servers"
                    : "sandbox all local MCP servers",
                  () =>
                    anySandboxed
                      ? rpc().disableAllLocal({}, rpcOptions())
                      : rpc().enableAllLocal({}, rpcOptions()),
                )
            : () => ctx.layout.settings(ctx.id),
      };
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
