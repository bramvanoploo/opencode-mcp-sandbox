import {
  Command,
  ComposerPill,
  Plugin,
  SettingsPage,
  Style,
  TitlebarItem,
  type ComposerPillRow,
  type ComposerPillTone,
  type Context as GuiPluginContext,
  type IconName,
} from "@opencode/plugin/gui";
import { createEffect, createSignal, For, type JSX, onCleanup, Show } from "solid-js";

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
  formatRpcError,
  formatSandboxLogEntry,
  getOutdatedPlugins,
  isRecord,
  McpSandboxRpc,
  parseActionResult,
  parseListInput,
  type McpSandboxStatusPayload,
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

const PRESET_COPY: Record<PresetId, { title: string; summary: string }> = {
  strict: {
    title: "Strict (Recommended)",
    summary: "No internet. Can only read your project and write temporary files.",
  },
  workspace: {
    title: "Workspace",
    summary: "No internet. Can read and edit files inside your project folder.",
  },
  "networked-npm": {
    title: "Developer (npm & GitHub)",
    summary: "Allows npm and GitHub downloads; blocks editing your project files.",
  },
};

const PALETTE = {
  safe: { color: "#3f8f5b", rgb: "63, 143, 91" },
  caution: { color: "#c28a2b", rgb: "194, 138, 43" },
  danger: { color: "#d0605e", rgb: "185, 74, 72" },
  info: { color: "#8a99ad", rgb: "130, 145, 165" },
} as const;

const ACTIVITY_OUTCOME_STYLES = {
  blocked: {
    bg: `rgba(${PALETTE.danger.rgb}, 0.08)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.25)`,
    badge: PALETTE.danger.color,
  },
  allowed: {
    bg: `rgba(${PALETTE.safe.rgb}, 0.08)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.25)`,
    badge: PALETTE.safe.color,
  },
  info: {
    bg: `rgba(${PALETTE.info.rgb}, 0.07)`,
    border: `rgba(${PALETTE.info.rgb}, 0.22)`,
    badge: PALETTE.info.color,
  },
} as const;

const SEGMENT_TONES = {
  safe: {
    bg: `rgba(${PALETTE.safe.rgb}, 0.16)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.55)`,
    color: PALETTE.safe.color,
  },
  caution: {
    bg: `rgba(${PALETTE.caution.rgb}, 0.16)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.55)`,
    color: PALETTE.caution.color,
  },
  open: {
    bg: `rgba(${PALETTE.danger.rgb}, 0.16)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.55)`,
    color: PALETTE.danger.color,
  },
  neutral: {
    bg: "var(--surface-raised-base)",
    border: "var(--border-strong-base)",
    color: "inherit",
  },
} as const;

const BADGE_TONES = {
  safe: {
    color: PALETTE.safe.color,
    bg: `rgba(${PALETTE.safe.rgb}, 0.14)`,
    border: `rgba(${PALETTE.safe.rgb}, 0.35)`,
  },
  caution: {
    color: PALETTE.caution.color,
    bg: `rgba(${PALETTE.caution.rgb}, 0.14)`,
    border: `rgba(${PALETTE.caution.rgb}, 0.35)`,
  },
  danger: {
    color: PALETTE.danger.color,
    bg: `rgba(${PALETTE.danger.rgb}, 0.14)`,
    border: `rgba(${PALETTE.danger.rgb}, 0.35)`,
  },
  neutral: {
    color: "inherit",
    bg: "var(--surface-raised-base)",
    border: "var(--border-weak-base)",
  },
} as const;

type BadgeTone = keyof typeof BADGE_TONES;
type LocalServerMode = "sandboxed" | "direct" | "blocked";
type SegmentTone = keyof typeof SEGMENT_TONES;

const ITEM_CARD_STYLE = {
  padding: "12px",
  "border-radius": "8px",
  border: "1px solid var(--border-weak-base)",
  background: "var(--surface-base)",
} as const;

function SettingsCard(props: {
  id?: string;
  border?: string;
  background?: string;
  children?: JSX.Element;
}) {
  return (
    <div
      id={props.id}
      style={{
        border: props.border ?? "1px solid var(--border-weak-base)",
        ...(props.background ? { background: props.background } : {}),
        "border-radius": "10px",
        padding: "16px",
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
      }}
    >
      {props.children}
    </div>
  );
}

function StatusBadge(props: { tone: BadgeTone; label: string; dot?: boolean }) {
  const palette = () => BADGE_TONES[props.tone];
  return (
    <span
      style={{
        display: "inline-flex",
        "align-items": "center",
        gap: "5px",
        "font-size": "11px",
        padding: "2px 8px",
        "border-radius": "999px",
        color: palette().color,
        background: palette().bg,
        border: `1px solid ${palette().border}`,
        "font-weight": 600,
        "white-space": "nowrap",
      }}
    >
      <Show when={props.dot}>
        <span
          style={{
            width: "6px",
            height: "6px",
            "border-radius": "999px",
            background: palette().color,
            "flex-shrink": 0,
          }}
        />
      </Show>
      {props.label}
    </span>
  );
}

function InfoTip(props: { ui: GuiPluginContext["ui"]; text: string }) {
  const icon = () =>
    props.ui.Icon ? (
      <props.ui.Icon name="info" size="small" />
    ) : (
      <span style={{ "font-size": "11px", "font-weight": 600 }}>?</span>
    );
  const trigger = (
    <span
      tabindex="0"
      role="note"
      aria-label={props.text}
      style={{
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        opacity: 0.6,
        cursor: "help",
        "vertical-align": "middle",
      }}
    >
      {icon()}
    </span>
  );
  return props.ui.Tooltip ? (
    <props.ui.Tooltip value={props.text}>{trigger}</props.ui.Tooltip>
  ) : (
    trigger
  );
}

function CalloutBanner(props: { tone: "danger" | "caution" | "safe"; title?: string; message: string }) {
  const accent = () => PALETTE[props.tone];
  return (
    <div
      style={{
        "font-size": "12px",
        "line-height": "1.45",
        padding: "10px 12px",
        "border-radius": "8px",
        background: `rgba(${accent().rgb}, 0.08)`,
        border: `1px solid rgba(${accent().rgb}, 0.28)`,
        "border-left": `3px solid ${accent().color}`,
      }}
    >
      <Show when={props.title}>
        <strong style={{ color: accent().color }}>{props.title}: </strong>
      </Show>
      <span>{props.message}</span>
    </div>
  );
}

function StatPill(props: { label: string; value: string; tone?: BadgeTone }) {
  const dotColor = () =>
    props.tone && props.tone !== "neutral" ? BADGE_TONES[props.tone].color : undefined;
  return (
    <div
      style={{
        flex: "1 1 130px",
        padding: "8px 12px",
        "border-radius": "8px",
        border: "1px solid var(--border-weak-base)",
        background: "var(--surface-base)",
        display: "flex",
        "flex-direction": "column",
        gap: "2px",
      }}
    >
      <div style={{ "font-size": "11px", opacity: 0.68 }}>{props.label}</div>
      <div
        style={{
          display: "flex",
          "align-items": "center",
          gap: "6px",
          "font-size": "13px",
          "font-weight": 600,
        }}
      >
        <Show when={dotColor()}>
          <span
            style={{
              width: "7px",
              height: "7px",
              "border-radius": "999px",
              background: dotColor(),
              "flex-shrink": 0,
            }}
          />
        </Show>
        <span>{props.value}</span>
      </div>
    </div>
  );
}

function CardHeader(props: {
  ui: GuiPluginContext["ui"];
  icon?: IconName;
  title: string;
  description?: string;
  badge?: { tone: BadgeTone; label: string; dot?: boolean };
  tip?: string;
  actions?: JSX.Element;
}) {
  return (
    <div
      style={{
        display: "flex",
        "justify-content": "space-between",
        "align-items": "flex-start",
        gap: "12px",
        "flex-wrap": "wrap",
      }}
    >
      <div style={{ flex: "1 1 240px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
          <Show when={props.icon && props.ui.Icon}>
            <span style={{ display: "inline-flex", opacity: 0.85 }}>
              <props.ui.Icon name={props.icon!} size="normal" />
            </span>
          </Show>
          <div style={{ "font-weight": 600, "font-size": "14px" }}>{props.title}</div>
          <Show when={props.badge}>
            {(b) => <StatusBadge tone={b().tone} label={b().label} dot={b().dot} />}
          </Show>
          <Show when={props.tip}>
            {(t) => <InfoTip ui={props.ui} text={t()} />}
          </Show>
        </div>
        <Show when={props.description}>
          <div style={{ "font-size": "12px", opacity: 0.72, "line-height": "1.45", "margin-top": "3px" }}>
            {props.description}
          </div>
        </Show>
      </div>
      <Show when={props.actions !== undefined}>
        <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
          {props.actions}
        </div>
      </Show>
    </div>
  );
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  tone?: SegmentTone;
  disabled?: boolean;
  tooltip?: string;
}

function SegmentedControl<T extends string>(props: {
  ui?: GuiPluginContext["ui"];
  value: T;
  disabled?: boolean;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      style={{
        display: "inline-flex",
        gap: "3px",
        padding: "2px",
        "border-radius": "8px",
        border: "1px solid var(--border-weak-base)",
        background: "var(--surface-base)",
      }}
    >
      <For each={props.options}>
        {(opt) => {
          const active = () => props.value === opt.value;
          const isDisabled = () => Boolean(props.disabled || opt.disabled);
          const t = SEGMENT_TONES[opt.tone ?? "neutral"];
          const button = (
            <button
              type="button"
              disabled={isDisabled()}
              aria-pressed={active()}
              onClick={() => {
                if (!active() && !isDisabled()) props.onChange(opt.value);
              }}
              style={{
                padding: "4px 10px",
                "border-radius": "6px",
                "font-size": "12px",
                border: active() ? `1px solid ${t.border}` : "1px solid transparent",
                background: active() ? t.bg : "transparent",
                color: active() ? t.color : "inherit",
                opacity: isDisabled() ? 0.45 : active() ? 1 : 0.75,
                "font-weight": active() ? 600 : 400,
                cursor: isDisabled() ? "default" : "pointer",
                "white-space": "nowrap",
              }}
            >
              {opt.label}
            </button>
          );
          return opt.tooltip && props.ui?.Tooltip ? (
            <props.ui.Tooltip value={opt.tooltip}>{button}</props.ui.Tooltip>
          ) : (
            button
          );
        }}
      </For>
    </div>
  );
}

function SettingRow(props: {
  ui?: GuiPluginContext["ui"];
  id?: string;
  title: string;
  description?: unknown;
  tip?: string;
  divided?: boolean;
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
        ...(props.divided
          ? { "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }
          : {}),
      }}
    >
      <div style={{ flex: "1 1 240px" }}>
        <div style={{ display: "flex", "align-items": "center", gap: "6px", "font-weight": 500 }}>
          <span>{props.title}</span>
          <Show when={props.tip && props.ui}>
            <InfoTip ui={props.ui!} text={props.tip!} />
          </Show>
        </div>
        <Show when={props.description}>
          <div style={{ "font-size": "12px", opacity: 0.72, "line-height": "1.4", "margin-top": "2px" }}>
            {props.description as never}
          </div>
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

function RuleListEditor(props: {
  ui: GuiPluginContext["ui"];
  monoFont: string;
  title: string;
  description: string;
  tip?: string;
  placeholder: string;
  emptyText: string;
  divided?: boolean;
  disabled: () => boolean;
  items: () => string[];
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = createSignal("");

  const addEntries = () => {
    if (props.disabled()) return;
    const entries = parseListInput(draft());
    if (entries.length === 0) return;
    const merged = [...new Set([...props.items(), ...entries])];
    props.onChange(merged);
    setDraft("");
  };

  return (
    <SettingRow
      ui={props.ui}
      title={props.title}
      description={props.description}
      tip={props.tip}
      divided={props.divided}
    >
      <div
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "6px",
          width: "320px",
          "max-width": "100%",
          "box-sizing": "border-box",
        }}
      >
        <div
          style={{
            "max-height": "116px",
            "overflow-y": "auto",
            display: "flex",
            "flex-direction": "column",
            gap: "2px",
            padding: "6px 8px",
            background: "var(--surface-base)",
            border: "1px solid var(--border-weak-base)",
            "border-radius": "6px",
            "box-sizing": "border-box",
          }}
        >
          <Show
            when={props.items().length > 0}
            fallback={
              <div style={{ opacity: 0.6, "font-size": "12px", padding: "2px 0" }}>
                {props.emptyText}
              </div>
            }
          >
            <For each={props.items()}>
              {(item) => (
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "8px",
                    "min-height": "24px",
                  }}
                >
                  <span
                    style={{
                      "font-family": props.monoFont,
                      "font-size": "12px",
                      "word-break": "break-all",
                      flex: "1",
                      "min-width": "0",
                    }}
                  >
                    {item}
                  </span>
                  <props.ui.Button
                    variant="ghost"
                    size="small"
                    disabled={props.disabled()}
                    onClick={() => props.onChange(props.items().filter((entry) => entry !== item))}
                  >
                    ×
                  </props.ui.Button>
                </div>
              )}
            </For>
          </Show>
        </div>
        <div
          style={{
            display: "flex",
            "align-items": "center",
            gap: "6px",
            width: "100%",
            "box-sizing": "border-box",
          }}
        >
          <div style={{ flex: "1", "min-width": "0" }}>
            <props.ui.TextInput
              label={`Add ${props.title}`}
              placeholder={props.placeholder}
              value={draft()}
              disabled={props.disabled()}
              onInput={setDraft}
              onSubmit={addEntries}
            />
          </div>
          <props.ui.Button
            variant="neutral"
            size="small"
            disabled={props.disabled()}
            onClick={addEntries}
          >
            Add
          </props.ui.Button>
        </div>
      </div>
    </SettingRow>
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
  remoteCount: number,
  blockedRemoteCount: number,
): { label: string; tone?: ComposerPillTone; icon: IconName; title: string } {
  const countsTitle = (sandboxed: number) =>
    remoteCount > 0
      ? `${sandboxed}/${localCount} local, ${blockedRemoteCount}/${remoteCount} remote`
      : `${sandboxed}/${localCount} local sandboxed`;
  switch (classifySandboxState(current.srtAvailable, localCount, sandboxedCount)) {
    case "unavailable":
      return {
        label: "MCP Sandbox unavailable",
        tone: "danger",
        icon: "warning",
        title: "MCP Sandbox — sandbox runtime unavailable",
      };
    case "empty":
      return {
        label: "MCP Sandbox",
        icon: "mcp",
        title:
          remoteCount > 0
            ? `MCP Sandbox (${blockedRemoteCount}/${remoteCount} remote blocked)`
            : "MCP Sandbox — no local servers configured",
      };
    case "off":
      return {
        label: "MCP Sandbox (off)",
        tone: "danger",
        icon: "mcp",
        title: `MCP Sandbox (${countsTitle(0)})`,
      };
    case "partial":
    case "active":
      return {
        label: `MCP Sandbox (${sandboxedCount}/${localCount})`,
        tone: sandboxedCount === localCount ? "success" : "warning",
        icon: "mcp",
        title: `MCP Sandbox (${countsTitle(sandboxedCount)})`,
      };
  }
}

function titlebarSummary(
  current: McpSandboxStatusPayload,
): { label: string; title: string; anyProtected: boolean } {
  const { remoteCount, servers } = current;
  const totalCount = servers.length;
  const protectedCount = servers.filter((s) => s.blocked || s.sandboxEnabled).length;
  const anyProtected = protectedCount > 0;
  const label = totalCount > 0 ? `MCP ${protectedCount}/${totalCount}` : "MCP";
  if (!current.srtAvailable && remoteCount === 0) {
    return { label, title: "MCP Sandbox off — sandbox runtime unavailable", anyProtected };
  }
  if (totalCount === 0) {
    return { label, title: "MCP Sandbox off — no servers configured", anyProtected };
  }
  if (protectedCount === totalCount) {
    return {
      label,
      title: `MCP Sandbox active (${protectedCount}/${totalCount} — click to disable all)`,
      anyProtected,
    };
  }
  if (protectedCount > 0) {
    return {
      label,
      title: `MCP Sandbox partial (${protectedCount}/${totalCount} — click to disable all)`,
      anyProtected,
    };
  }
  return {
    label,
    title: `MCP Sandbox off (0/${totalCount} — click to protect all)`,
    anyProtected,
  };
}

export default Plugin.define({
  setup(ctx) {
    const [status, setStatus] = createSignal<McpSandboxStatusPayload>(DEFAULT_STATUS);
    const [busy, setBusy] = createSignal(false);
    const [templateDraft, setTemplateDraft] = createSignal<SrtProfileConfig>(createDefaultTemplate());
    const [templateDirty, setTemplateDirty] = createSignal(false);
    const [templateExpanded, setTemplateExpanded] = createSignal(false);

    const monoFont = () => ctx.appearance?.font("mono") ?? "monospace";
    const localServers = () => status().servers.filter((s) => s.sandboxable);
    const remoteServers = () => status().servers.filter((s) => !s.sandboxable);
    const blockedLocalCount = () => localServers().filter((s) => s.blocked).length;
    const blockedRemoteCount = () => remoteServers().filter((s) => s.blocked).length;
    const totalBlockedCount = () =>
      status().blockedCount ?? status().servers.filter((s) => s.blocked).length;
    const customLocalCount = () =>
      localServers().filter((s) => !profilesEqual(s.config, status().template)).length;
    const companions = () => status().companions ?? [];
    const missingCompanions = () => companions().filter((c) => !c.installed);
    const outdatedPlugins = () => getOutdatedPlugins(status());

    const activeTemplatePreset = (): PresetId | undefined =>
      PRESETS.find((p) => profilesEqual(templateDraft(), p.profile))?.id;

    const heroBadge = (): { label: string; tone: BadgeTone } => {
      const s = status();
      if (!s.srtAvailable) return { label: "Sandbox unavailable", tone: "danger" };
      if (s.servers.length === 0) return { label: "No servers", tone: "neutral" };
      if (totalBlockedCount() === s.servers.length) return { label: "All blocked", tone: "safe" };
      const activeLocal = localServers().filter((srv) => !srv.blocked);
      const openRemotes = remoteServers().filter((srv) => !srv.blocked).length;
      const sandboxedActive = activeLocal.filter((srv) => srv.sandboxEnabled).length;
      if (sandboxedActive === activeLocal.length && openRemotes === 0) return { label: "Protected", tone: "safe" };
      if (sandboxedActive > 0 || totalBlockedCount() > 0) return { label: "Partially protected", tone: "caution" };
      return { label: "Unprotected", tone: "danger" };
    };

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
      const [advancedOpen, setAdvancedOpen] = createSignal(false);

      const updateNetList = (
        key: "allowedDomains" | "deniedDomains" | "allowUnixSockets",
        items: string[],
      ) => {
        const next = cloneProfile(props.profile);
        next.network[key] = items;
        props.onChange(next);
      };

      const updateFsList = (
        key: "allowRead" | "denyRead" | "allowWrite" | "denyWrite",
        items: string[],
      ) => {
        const next = cloneProfile(props.profile);
        next.filesystem[key] = items;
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

      const activeAdvancedCount = () => {
        let count = 0;
        if (props.profile.network.allowLocalBinding) count++;
        if (props.profile.network.allowAllUnixSockets) count++;
        if (props.profile.network.allowUnixSockets.length > 0) count++;
        if (props.profile.allowPty) count++;
        if (props.profile.enableWeakerNestedSandbox) count++;
        return count;
      };

      return (
        <div style={{ display: "flex", "flex-direction": "column", gap: "12px", "margin-top": "4px" }}>
          {/* Internet Access */}
          <div style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
            <div style={{ "font-size": "12px", "font-weight": 600, opacity: 0.72, "text-transform": "uppercase", "letter-spacing": "0.04em" }}>
              Internet Access
            </div>
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Allowed websites"
              description="Websites this server is allowed to connect to. Leave empty to block all internet access."
              tip="Use exact domains like github.com or wildcards like *.npmjs.org. Press Enter to add."
              placeholder="e.g. github.com or *.npmjs.org"
              emptyText="No websites allowed (offline)"
              disabled={busy}
              items={() => props.profile.network.allowedDomains}
              onChange={(items) => updateNetList("allowedDomains", items)}
            />
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Blocked websites"
              description="Websites that are always blocked, even if matched by an allowed wildcard."
              placeholder="e.g. example.com"
              emptyText="No websites explicitly blocked"
              divided
              disabled={busy}
              items={() => props.profile.network.deniedDomains}
              onChange={(items) => updateNetList("deniedDomains", items)}
            />
          </div>

          {/* File Access */}
          <div
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "10px",
              "padding-top": "10px",
              "border-top": "1px solid var(--border-weak-base)",
            }}
          >
            <div style={{ "font-size": "12px", "font-weight": 600, opacity: 0.72, "text-transform": "uppercase", "letter-spacing": "0.04em" }}>
              File Access
            </div>
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Folders allowed to read"
              description="Folders the server can read files from (use '.' for your current project)."
              placeholder="e.g. . or ~/.config"
              emptyText="No readable folders configured"
              disabled={busy}
              items={() => props.profile.filesystem.allowRead}
              onChange={(items) => updateFsList("allowRead", items)}
            />
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Protected folders (never read)"
              description="Private folders kept hidden from the server, such as SSH keys or cloud credentials."
              placeholder="e.g. ~/.ssh or ~/.aws"
              emptyText="No hidden folders configured"
              divided
              disabled={busy}
              items={() => props.profile.filesystem.denyRead}
              onChange={(items) => updateFsList("denyRead", items)}
            />
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Folders allowed to edit"
              description="Folders where the server is permitted to create or modify files."
              placeholder="e.g. /tmp or ."
              emptyText="No writable folders (read-only)"
              divided
              disabled={busy}
              items={() => props.profile.filesystem.allowWrite}
              onChange={(items) => updateFsList("allowWrite", items)}
            />
            <RuleListEditor
              ui={ctx.ui}
              monoFont={monoFont()}
              title="Protected files (never edit)"
              description="Sensitive files that can never be changed (OpenCode and sandbox configs are always protected)."
              placeholder="e.g. .env or *.key"
              emptyText="No extra write-protected patterns"
              divided
              disabled={busy}
              items={() => props.profile.filesystem.denyWrite}
              onChange={(items) => updateFsList("denyWrite", items)}
            />
          </div>

          {/* Advanced System Options */}
          <div style={{ "padding-top": "10px", "border-top": "1px solid var(--border-weak-base)" }}>
            <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <ctx.ui.Button
                variant="ghost"
                size="small"
                icon={advancedOpen() ? "chevron-down" : "chevron-right"}
                onClick={() => setAdvancedOpen((prev) => !prev)}
              >
                Advanced system options
              </ctx.ui.Button>
              <Show when={activeAdvancedCount() > 0}>
                <StatusBadge tone="caution" label={`${activeAdvancedCount()} enabled`} />
              </Show>
            </div>

            <Show when={advancedOpen()}>
              <div style={{ display: "flex", "flex-direction": "column", gap: "10px", "margin-top": "10px" }}>
                <SettingRow
                  ui={ctx.ui}
                  title="Allow local network ports"
                  description="Let this server listen on localhost ports (needed if it starts a local web server)."
                  tip="Lets this server listen for local network connections on your own computer."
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
                  ui={ctx.ui}
                  title="Allow all local background connections"
                  description="Let this server talk to local background services on your machine."
                  tip="Lets this server connect to any local background service (such as Docker or local databases). Prefer listing specific socket files below when possible."
                  divided
                >
                  <ctx.ui.Switch
                    label="Allow all local sockets"
                    hideLabel
                    checked={props.profile.network.allowAllUnixSockets}
                    disabled={busy()}
                    onChange={(checked) => updateBool("allowAllUnixSockets", checked)}
                  />
                </SettingRow>
                <RuleListEditor
                  ui={ctx.ui}
                  monoFont={monoFont()}
                  title="Allowed local sockets"
                  description="Specific local socket file paths this server may connect to."
                  placeholder="e.g. /var/run/docker.sock"
                  emptyText="No specific sockets allowed"
                  divided
                  disabled={busy}
                  items={() => props.profile.network.allowUnixSockets}
                  onChange={(items) => updateNetList("allowUnixSockets", items)}
                />
                <SettingRow
                  ui={ctx.ui}
                  title="Allow terminal access (macOS)"
                  description="Allow interactive terminal features on macOS if a server needs them."
                  divided
                >
                  <ctx.ui.Switch
                    label="Allow terminal access"
                    hideLabel
                    checked={props.profile.allowPty}
                    disabled={busy()}
                    onChange={(checked) => updateBool("allowPty", checked)}
                  />
                </SettingRow>
                <SettingRow
                  ui={ctx.ui}
                  title="Container compatibility mode"
                  description="Use a lighter sandbox when running inside Docker or another container."
                  tip="Reduces isolation slightly so the sandbox can still run inside Docker or virtualized Linux environments."
                  divided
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
            </Show>
          </div>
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

      const emptyMessage = () => {
        if (!props.logs || props.logs.entries.length === 0) {
          return "No sandbox events recorded yet. Turn on Sandboxed mode for this server to start logging.";
        }
        return `No log entries match "${props.query.trim()}".`;
      };

      return (
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "8px",
            "margin-top": "4px",
            "padding-top": "10px",
            "border-top": "1px solid var(--border-weak-base)",
          }}
        >
          <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
            <div>
              <div style={{ "font-weight": 600, "font-size": "13px" }}>{`Activity log: ${props.serverName}`}</div>
              <div style={{ "font-size": "12px", opacity: 0.72 }}>
                {props.logs
                  ? `${props.logs.allowedCount} allowed · ${props.logs.blockedCount} blocked · ${Math.ceil(props.logs.sizeBytes / 1024)} KB`
                  : "Loading sandbox history..."}
              </div>
            </div>
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "align-items": "center" }}>
              <div style={{ width: "170px" }}>
                <ctx.ui.TextInput
                  label={`Filter logs for ${props.serverName}`}
                  placeholder="Search logs..."
                  value={props.query}
                  onInput={props.onQueryChange}
                />
              </div>
              <SegmentedControl
                ui={ctx.ui}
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
                variant="ghost"
                size="small"
                onClick={() => props.onClear()}
              >
                Clear log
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
              "font-family": monoFont(),
              "font-size": "11px",
            }}
          >
            <Show
              when={filteredEntries().length > 0}
              fallback={<div style={{ opacity: 0.65, padding: "4px 0" }}>{emptyMessage()}</div>}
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
                        padding: "5px 8px",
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

    const UninstallButton = (btnProps: { name: string }) => {
      const [confirming, setConfirming] = createSignal(false);
      return (
        <Show
          when={confirming()}
          fallback={
            <ctx.ui.Tooltip value="Uninstall server from opencode.json">
              <ctx.ui.IconButton
                icon="trash"
                label="Uninstall"
                variant="ghost-muted"
                size="small"
                disabled={busy()}
                onClick={() => setConfirming(true)}
              />
            </ctx.ui.Tooltip>
          }
        >
          <ctx.ui.Button
            variant="danger"
            size="small"
            disabled={busy()}
            onClick={() => {
              void runAction(`uninstall ${btnProps.name}`, () =>
                rpc().uninstallServer({ name: btnProps.name }, rpcOptions()),
              ).then((ok) => {
                if (ok) setConfirming(false);
              });
            }}
          >
            Remove
          </ctx.ui.Button>
          <ctx.ui.Button
            variant="neutral"
            size="small"
            disabled={busy()}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </ctx.ui.Button>
        </Show>
      );
    };

    const ServerRowCard = (props: {
      id?: string;
      name: string;
      badge: { tone: BadgeTone; label: string };
      subtitle: string;
      error?: string;
      subActions?: unknown;
      actions: unknown;
      children?: unknown;
    }) => (
      <div
        id={props.id}
        style={{
          ...ITEM_CARD_STYLE,
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
        }}
      >
        <div
          style={{
            display: "flex",
            "justify-content": "space-between",
            "align-items": "flex-start",
            gap: "12px",
            "flex-wrap": "wrap",
          }}
        >
          <div style={{ flex: "1 1 220px", "min-width": "0" }}>
            <div style={{ display: "flex", "align-items": "center", gap: "6px", "flex-wrap": "wrap" }}>
              <strong style={{ "font-size": "13px" }}>{props.name}</strong>
              <StatusBadge tone={props.badge.tone} label={props.badge.label} dot />
            </div>
            <div
              style={{
                "font-size": "12px",
                opacity: 0.7,
                "margin-top": "3px",
                "font-family": monoFont(),
                "word-break": "break-all",
              }}
            >
              {props.subtitle}
            </div>
            <Show when={props.error}>
              <div style={{ "font-size": "11px", color: PALETTE.danger.color, "margin-top": "3px" }}>
                {props.error}
              </div>
            </Show>
            <Show when={props.subActions}>
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  "align-items": "center",
                  "flex-wrap": "wrap",
                  "margin-top": "8px",
                }}
              >
                {props.subActions as never}
              </div>
            </Show>
          </div>
          <div
            style={{
              display: "flex",
              gap: "6px",
              "align-items": "center",
              "flex-wrap": "nowrap",
              "margin-left": "auto",
              "max-width": "100%",
              "overflow-x": "auto",
            }}
          >
            {props.actions as never}
          </div>
        </div>
        {props.children as never}
      </div>
    );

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

      let lastServerConfig = server()?.config;

      createEffect(() => {
        const latest = server()?.config;
        if (!latest) return;
        if (!dirty() || (lastServerConfig && !profilesEqual(latest, lastServerConfig))) {
          lastServerConfig = latest;
          setDraft(cloneProfile(latest));
          setDirty(false);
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

      const setLocalMode = (mode: LocalServerMode) => {
        const current = server();
        if (!current) return;

        if (mode === "blocked") {
          void runAction(`block ${props.name}`, () =>
            rpc().blockServer({ name: props.name, blocked: true }, rpcOptions()),
          );
          return;
        }

        const wantSandbox = mode === "sandboxed";
        void runAction(
          wantSandbox ? `sandbox ${props.name}` : `unsandbox ${props.name}`,
          async () => {
            if (current.blocked) {
              const unblocked = parseActionResult(
                await rpc().blockServer({ name: props.name, blocked: false }, rpcOptions()),
              );
              if (!unblocked.ok) return unblocked;
            }
            return rpc().toggleServer({ name: props.name, enabled: wantSandbox }, rpcOptions());
          },
        ).then((ok) => {
          if (ok && logsExpanded()) void loadLogs();
        });
      };

      return (
        <Show when={server()}>
          {(current) => {
            const currentMode = (): LocalServerMode =>
              current().blocked ? "blocked" : current().sandboxEnabled ? "sandboxed" : "direct";

            const badge = (): { label: string; tone: BadgeTone } =>
              current().blocked
                ? { label: "Blocked", tone: "danger" }
                : current().sandboxEnabled
                  ? { label: isDefault() ? "Sandboxed" : "Sandboxed · Custom", tone: "safe" }
                  : { label: "Not sandboxed", tone: "caution" };

            return (
              <ServerRowCard
                id={props.isFirst ? "servers" : undefined}
                name={props.name}
                badge={badge()}
                subtitle={`${current().command ? current().command!.join(" ") : "local command"} · ${current().runtimeStatus}`}
                error={current().runtimeError}
                subActions={
                  <>
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      icon={expanded() ? "chevron-down" : "sliders"}
                      disabled={busy()}
                      onClick={() => {
                        const next = !expanded();
                        setExpanded(next);
                        if (next) setLogsExpanded(false);
                      }}
                    >
                      {expanded() ? "Close rules" : dirty() ? "Rules*" : "Rules"}
                    </ctx.ui.Button>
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
                  </>
                }
                actions={
                  <>
                    <SegmentedControl
                      ui={ctx.ui}
                      value={currentMode()}
                      disabled={busy()}
                      options={[
                        {
                          value: "sandboxed",
                          label: "Sandboxed",
                          tone: "safe",
                          disabled: !status().srtAvailable,
                          tooltip: status().srtAvailable
                            ? "Run inside an isolated sandbox (recommended)"
                            : "Sandbox runtime is unavailable",
                        },
                        {
                          value: "direct",
                          label: "No sandbox",
                          tone: "caution",
                          tooltip: "Run directly on your computer without sandbox limits",
                        },
                        {
                          value: "blocked",
                          label: "Blocked",
                          tone: "open",
                          tooltip: "Completely block this server so the AI cannot use it",
                        },
                      ]}
                      onChange={setLocalMode}
                    />
                    <UninstallButton name={props.name} />
                  </>
                }
              >

                <Show when={expanded()}>
                  <div
                    style={{
                      display: "flex",
                      "flex-direction": "column",
                      gap: "10px",
                      "padding-top": "10px",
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
                      title={`Save rules for ${props.name}`}
                      description="Save custom rules for this server, or reset it back to the Default Sandbox Rules."
                      divided
                    >
                      <Show when={dirty()}>
                        <StatusBadge tone="caution" label="Unsaved changes" />
                      </Show>
                      <ctx.ui.Button
                        variant="ghost"
                        size="small"
                        onClick={() => setShowJson((prev) => !prev)}
                      >
                        {showJson() ? "Hide JSON" : "Preview JSON"}
                      </ctx.ui.Button>
                      <ctx.ui.Button
                        variant="neutral"
                        size="small"
                        disabled={busy() || (isDefault() && !dirty())}
                        onClick={() => {
                          void runAction(`reset ${props.name} to default rules`, () =>
                            rpc().applyTemplateToServer({ name: props.name }, rpcOptions()),
                          ).then((ok) => {
                            if (ok) {
                              setDirty(false);
                              if (logsExpanded()) void loadLogs();
                            }
                          });
                        }}
                      >
                        Reset to defaults
                      </ctx.ui.Button>
                      <ctx.ui.Button
                        variant="contrast"
                        size="small"
                        disabled={busy()}
                        onClick={() => {
                          void runAction(`save rules for ${props.name}`, () =>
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
                        Save rules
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
              </ServerRowCard>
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
          title: "Local MCP servers",
          description: "Sandbox, unsandbox, or block local MCP servers running on your computer",
        },
        {
          id: "remote-servers",
          title: "Remote MCP servers",
          description: "Allow, block, or auto-block cloud MCP servers",
        },
        {
          id: "template",
          title: "Default sandbox rules",
          description: "Choose a preset or customize default rules for local MCP servers",
        },
        {
          id: "servers",
          title: "Configured MCP servers",
          description: "Switch a server between sandboxed, no sandbox, and blocked, or edit its rules",
        },
        {
          id: "show-bubble",
          title: "Show prompt bubble",
          description: "Show the MCP Sandbox bubble above the prompt input",
        },
        {
          id: "show-header-button",
          title: "Show header toggle button",
          description: "Show the MCP Sandbox toggle button in the window header",
        },
      ],
      render: () => (
        <div style={{ display: "flex", "flex-direction": "column", gap: "14px", padding: "12px 0" }}>
          {/* 1. Status Hero */}
          <SettingsCard>
            <CardHeader
              ui={ctx.ui}
              icon="mcp"
              title="MCP Sandbox"
              badge={{ ...heroBadge(), dot: true }}
              description="Controls external tool servers (MCPs) and isolates local ones in a protective sandbox."
              actions={
                <ctx.ui.Tooltip value="Refresh server list and status">
                  <ctx.ui.Button
                    variant="neutral"
                    size="small"
                    icon="refresh"
                    disabled={busy()}
                    onClick={() => void refreshStatus(true)}
                  >
                    Refresh
                  </ctx.ui.Button>
                </ctx.ui.Tooltip>
              }
            />

            <Show when={status().configError}>
              <CalloutBanner
                tone="danger"
                title="Configuration error — servers blocked for safety"
                message={status().configError!}
              />
            </Show>

            <Show when={!status().srtAvailable}>
              <CalloutBanner
                tone="caution"
                title="Sandbox runtime unavailable"
                message="Local servers cannot be sandboxed because the sandbox runtime is unavailable. You can still block or remove servers below."
              />
            </Show>

            <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
              <StatPill
                label="Local servers"
                value={
                  status().localCount > 0
                    ? `${status().sandboxedCount} / ${status().localCount} sandboxed`
                    : "None configured"
                }
                tone={
                  status().localCount === 0
                    ? "neutral"
                    : status().sandboxedCount === status().localCount
                      ? "safe"
                      : status().sandboxedCount > 0
                        ? "caution"
                        : "danger"
                }
              />
              <StatPill
                label="Remote servers"
                value={
                  status().remoteCount > 0
                    ? `${status().remoteCount} (${blockedRemoteCount()} blocked)`
                    : "None configured"
                }
                tone={
                  status().remoteCount === 0
                    ? "neutral"
                    : blockedRemoteCount() === status().remoteCount
                      ? "safe"
                      : "caution"
                }
              />
              <StatPill
                label="Blocked overall"
                value={`${totalBlockedCount()} of ${status().servers.length}`}
                tone={totalBlockedCount() > 0 ? "danger" : "neutral"}
              />
            </div>

            <SettingRow
              ui={ctx.ui}
              id="block-everything"
              title="Emergency access control"
              description="Immediately block or restore every local and remote MCP server at once."
              divided
            >
              <ctx.ui.Button
                variant="danger"
                size="small"
                disabled={busy() || status().servers.length === 0}
                onClick={() =>
                  void runAction("block all MCP servers", () => rpc().blockAll({}, rpcOptions()))
                }
              >
                Block all servers
              </ctx.ui.Button>
              <ctx.ui.Button
                variant="neutral"
                size="small"
                disabled={busy() || totalBlockedCount() === 0}
                onClick={() =>
                  void runAction("unblock all MCP servers", () =>
                    rpc().unblockAll({}, rpcOptions()),
                  )
                }
              >
                Unblock all
              </ctx.ui.Button>
            </SettingRow>
          </SettingsCard>

          {/* 2. Local MCP Servers */}
          <SettingsCard id="bulk-actions">
            <CardHeader
              ui={ctx.ui}
              icon="server"
              title={`Local MCP Servers (${localServers().length})`}
              description="Run on your computer. Set each server to Sandboxed (recommended), No sandbox, or Blocked."
              tip="Local MCP servers run as programs on your computer, so MCP Sandbox can restrict which files and websites they can touch."
              actions={
                <Show when={localServers().length > 0}>
                  <>
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy() || !status().srtAvailable || localServers().length === 0}
                      onClick={() =>
                        void runAction("sandbox all local MCP servers", () =>
                          rpc().enableAllLocal({}, rpcOptions()),
                        )
                      }
                    >
                      Sandbox all
                    </ctx.ui.Button>
                    <ctx.ui.Button
                      variant="neutral"
                      size="small"
                      disabled={busy() || status().sandboxedCount === 0}
                      onClick={() =>
                        void runAction("unsandbox all local MCP servers", () =>
                          rpc().disableAllLocal({}, rpcOptions()),
                        )
                      }
                    >
                      Unsandbox all
                    </ctx.ui.Button>
                  </>
                </Show>
              }
            />

            <Show
              when={localServers().length > 0}
              fallback={
                <div
                  id="servers"
                  style={{
                    ...ITEM_CARD_STYLE,
                    "font-size": "12px",
                    opacity: 0.72,
                  }}
                >
                  No local MCP servers found. When you add a local MCP server to OpenCode, it will appear here so you can sandbox or block it in one click.
                </div>
              }
            >
              <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                <For each={localServers().map((s) => s.name)}>
                  {(name, idx) => <LocalServerRow name={name} isFirst={idx() === 0} />}
                </For>
              </div>
              <Show when={blockedLocalCount() > 0}>
                <div style={{ "font-size": "12px", opacity: 0.7 }}>
                  {`${blockedLocalCount()} local server(s) currently blocked. Switch them to Sandboxed or No sandbox to re-enable.`}
                </div>
              </Show>
            </Show>
          </SettingsCard>

          {/* 3. Remote MCP Servers (same card layout & row design as Local!) */}
          <SettingsCard id="remote-servers">
            <CardHeader
              ui={ctx.ui}
              icon="globe"
              title={`Remote MCP Servers (${remoteServers().length})`}
              description="Run on external cloud services. They cannot be sandboxed locally, so you can choose Allowed or Blocked."
              tip="Remote servers run over the internet on someone else's computer. Because they don't run locally, OS sandboxing cannot wrap them — blocking prevents OpenCode from calling them."
              actions={
                <Show when={remoteServers().length > 0}>
                  <>
                    <ctx.ui.Button
                      variant="danger"
                      size="small"
                      disabled={busy() || blockedRemoteCount() === remoteServers().length}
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
                      disabled={busy() || blockedRemoteCount() === 0}
                      onClick={() =>
                        void runAction("unblock all remote MCP servers", () =>
                          rpc().unblockAllRemote({}, rpcOptions()),
                        )
                      }
                    >
                      Unblock all remote
                    </ctx.ui.Button>
                  </>
                </Show>
              }
            />

            <SettingRow
              ui={ctx.ui}
              id="block-remote-default"
              title="Block new remote servers automatically"
              description="Automatically block any newly added remote MCP servers until you explicitly allow them."
              divided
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

            <Show
              when={remoteServers().length > 0}
              fallback={
                <div
                  style={{
                    ...ITEM_CARD_STYLE,
                    "font-size": "12px",
                    opacity: 0.72,
                  }}
                >
                  No remote MCP servers configured.
                </div>
              }
            >
              <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                <For each={remoteServers()}>
                  {(server) => (
                    <ServerRowCard
                      name={server.name}
                      badge={{
                        tone: server.blocked ? "danger" : "caution",
                        label: server.blocked ? "Blocked" : "Allowed",
                      }}
                      subtitle={`${server.url ?? "Remote server"} · ${server.runtimeStatus}`}
                      actions={
                        <>
                          <SegmentedControl
                            ui={ctx.ui}
                            value={server.blocked ? "blocked" : "allowed"}
                            disabled={busy()}
                            options={[
                              {
                                value: "allowed",
                                label: "Allowed",
                                tone: "caution",
                                tooltip: "Allow OpenCode to connect to this remote server",
                              },
                              {
                                value: "blocked",
                                label: "Blocked",
                                tone: "open",
                                tooltip: "Completely block this remote server",
                              },
                            ]}
                            onChange={(next) =>
                              void runAction(
                                next === "blocked" ? `block ${server.name}` : `unblock ${server.name}`,
                                () =>
                                  rpc().blockServer(
                                    { name: server.name, blocked: next === "blocked" },
                                    rpcOptions(),
                                  ),
                              )
                            }
                          />
                          <UninstallButton name={server.name} />
                        </>
                      }
                    />
                  )}
                </For>
              </div>
            </Show>
          </SettingsCard>

          {/* 4. Default Sandbox Rules (Template) */}
          <SettingsCard id="template">
            <CardHeader
              ui={ctx.ui}
              icon="sliders"
              title="Default Sandbox Rules"
              badge={
                templateDirty()
                  ? { label: "Unsaved changes", tone: "caution" }
                  : activeTemplatePreset()
                    ? { label: PRESET_COPY[activeTemplatePreset()!].title, tone: "safe" }
                    : { label: "Custom", tone: "neutral" }
              }
              description="Starting rules used whenever you sandbox a local server. Pick a preset or customize the rules below."
              actions={
                <>
                  <Show when={localServers().length > 0}>
                    <ctx.ui.Tooltip value="Overwrite every local server's custom rules with these default rules">
                      <ctx.ui.Button
                        variant="neutral"
                        size="small"
                        disabled={busy()}
                        onClick={() =>
                          void runAction("apply default rules to all local MCP servers", () =>
                            rpc().applyTemplateToAll({}, rpcOptions()),
                          )
                        }
                      >
                        {customLocalCount() > 0
                          ? `Apply to all local (${customLocalCount()} customized)`
                          : "Apply to all local"}
                      </ctx.ui.Button>
                    </ctx.ui.Tooltip>
                  </Show>
                  <ctx.ui.Button
                    variant="neutral"
                    size="small"
                    icon={templateExpanded() ? "chevron-down" : "chevron-right"}
                    onClick={() => setTemplateExpanded((prev) => !prev)}
                  >
                    {templateExpanded() ? "Hide rules" : "Customize rules"}
                  </ctx.ui.Button>
                </>
              }
            />

            {/* Quick Presets always visible & clearly explained */}
            <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
              <For each={PRESETS}>
                {(preset) => {
                  const copy = PRESET_COPY[preset.id];
                  const isActive = () => activeTemplatePreset() === preset.id;
                  return (
                    <button
                      type="button"
                      disabled={busy()}
                      onClick={() => {
                        void runAction(`load ${copy.title} preset`, () =>
                          rpc().applyPresetToTemplate(
                            { presetId: preset.id as PresetId },
                            rpcOptions(),
                          ),
                        ).then((ok) => {
                          if (ok) setTemplateDirty(false);
                        });
                      }}
                      style={{
                        flex: "1 1 180px",
                        "text-align": "left",
                        padding: "10px 12px",
                        "border-radius": "8px",
                        border: isActive()
                          ? `1px solid rgba(${PALETTE.safe.rgb}, 0.55)`
                          : "1px solid var(--border-weak-base)",
                        background: isActive()
                          ? `rgba(${PALETTE.safe.rgb}, 0.08)`
                          : "var(--surface-base)",
                        color: "inherit",
                        cursor: busy() ? "default" : "pointer",
                        display: "flex",
                        "flex-direction": "column",
                        gap: "4px",
                      }}
                    >
                      <div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "6px" }}>
                        <strong style={{ "font-size": "12px" }}>{copy.title}</strong>
                        <Show when={isActive()}>
                          <StatusBadge tone="safe" label="Active" />
                        </Show>
                      </div>
                      <div style={{ "font-size": "11px", opacity: 0.75, "line-height": "1.35" }}>
                        {copy.summary}
                      </div>
                    </button>
                  );
                }}
              </For>
            </div>

            <Show when={templateExpanded()}>
              <div style={{ "padding-top": "8px", "border-top": "1px solid var(--border-weak-base)" }}>
                <ProfileEditor
                  profile={templateDraft()}
                  onChange={(next) => {
                    setTemplateDirty(true);
                    setTemplateDraft(next);
                  }}
                />
                <div style={{ "margin-top": "12px" }}>
                  <SettingRow
                    title="Save default rules"
                    description="Existing servers with custom rules keep their own settings until you click 'Apply to all local'."
                    divided
                  >
                    <Show when={templateDirty()}>
                      <ctx.ui.Button
                        variant="ghost"
                        size="small"
                        disabled={busy()}
                        onClick={() => {
                          setTemplateDraft(cloneProfile(status().template));
                          setTemplateDirty(false);
                        }}
                      >
                        Discard
                      </ctx.ui.Button>
                    </Show>
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      disabled={busy()}
                      onClick={() => {
                        void runAction("save default rules", () =>
                          rpc().updateTemplate({ template: templateDraft() }, rpcOptions()),
                        ).then((ok) => {
                          if (ok) setTemplateDirty(false);
                        });
                      }}
                    >
                      Save default rules
                    </ctx.ui.Button>
                  </SettingRow>
                </div>
              </div>
            </Show>
          </SettingsCard>

          {/* 5. Display & Controls (identical across all 3 plugins) */}
          <SettingsCard>
            <CardHeader
              ui={ctx.ui}
              icon="appearance"
              title="Display & Controls"
              description="Choose where quick shortcuts appear in OpenCode and open the raw configuration file."
            />

            <SettingRow
              id="show-bubble"
              title="Show prompt bubble"
              description="Show the MCP Sandbox status bubble above the prompt box for quick per-server toggles."
              divided
            >
              <ctx.ui.Switch
                label="Show prompt bubble"
                hideLabel
                checked={status().servers.length > 0 && status().showBubble}
                disabled={busy() || status().servers.length === 0}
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
              description="Show the MCP Sandbox button in the window header to quickly sandbox or unsandbox all local servers."
              divided
            >
              <ctx.ui.Switch
                label="Show header toggle button"
                hideLabel
                checked={status().servers.length > 0 && status().showHeaderButton}
                disabled={busy() || status().servers.length === 0}
                onChange={(checked) =>
                  void runAction(
                    checked ? "show header toggle button" : "hide header toggle button",
                    () => rpc().setShowHeaderButton({ show: checked }, rpcOptions()),
                  )
                }
              />
            </SettingRow>

            <SettingRow
              title="Configuration file"
              description={
                <span style={{ "font-family": monoFont(), "word-break": "break-all" }}>
                  {status().configPath || "~/.config/opencode/mcp-sandbox.json"}
                </span>
              }
              divided
            >
              <ctx.ui.Button
                variant="neutral"
                size="small"
                icon="open-file"
                disabled={!status().configPath}
                onClick={() => void openConfigFile()}
              >
                Open mcp-sandbox.json
              </ctx.ui.Button>
            </SettingRow>
          </SettingsCard>

          {/* 6. Security Suite / Companion Plugins (identical across all 3 plugins) */}
          <Show when={companions().length > 0}>
            <SettingsCard
              border={
                missingCompanions().length > 0
                  ? `1px solid rgba(${PALETTE.caution.rgb}, 0.45)`
                  : undefined
              }
              background={
                missingCompanions().length > 0
                  ? `rgba(${PALETTE.caution.rgb}, 0.05)`
                  : undefined
              }
            >
              <CardHeader
                ui={ctx.ui}
                icon="shield"
                title="OpenCode Security Suite"
                badge={
                  missingCompanions().length === 0
                    ? { label: "Complete (3/3)", tone: "safe", dot: true }
                    : { label: `${3 - missingCompanions().length}/3 installed`, tone: "caution" }
                }
                description={
                  missingCompanions().length > 0
                    ? "MCP Sandbox protects external MCP servers. Add the companion plugins below to also protect built-in file/terminal tools and stop accidental data leaks."
                    : "All three companion security plugins are installed and working together."
                }
                actions={
                  <>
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
                  </>
                }
              />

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
                      <div
                        style={{
                          ...ITEM_CARD_STYLE,
                          display: "flex",
                          "justify-content": "space-between",
                          "align-items": "center",
                          gap: "12px",
                          "flex-wrap": "wrap",
                        }}
                      >
                        <div style={{ flex: "1 1 260px" }}>
                          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
                            <strong style={{ "font-size": "13px" }}>{comp.title}</strong>
                            <StatusBadge tone={badge().tone} label={badge().label} dot />
                            <Show when={comp.installedVersion}>
                              <span style={{ "font-size": "11px", opacity: 0.6 }}>
                                v{comp.installedVersion}
                              </span>
                            </Show>
                          </div>
                          <div style={{ "font-size": "12px", opacity: 0.78, "margin-top": "3px", "line-height": "1.4" }}>
                            {comp.installed ? comp.summary : comp.recommendation}
                          </div>
                          <Show when={comp.failedError}>
                            <div style={{ "font-size": "11px", color: PALETTE.danger.color, "margin-top": "3px" }}>
                              {comp.failedError}
                            </div>
                          </Show>
                        </div>

                        <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-wrap": "wrap" }}>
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
            </SettingsCard>
          </Show>

          {/* 7. Links */}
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
        if (current.showBubble === false || current.servers.length === 0) return undefined;
        const local = localServers();
        const remote = remoteServers();
        const sandboxedCount = local.filter((s) => s.sandboxEnabled).length;
        const blockedRemote = remote.filter((s) => s.blocked).length;
        const directory = input.session?.directory ?? ctx.sessions.current()?.directory;
        const opts = directory ? { location: { directory } } : {};
        const meta = pillSummary(
          current,
          local.length,
          sandboxedCount,
          remote.length,
          blockedRemote,
        );

        const serverRows: ComposerPillRow[] = local.map((server) => ({
          id: `toggle:${server.name}`,
          label: server.name,
          icon: server.blocked ? "circle-ban-sign" : server.sandboxEnabled ? "lock" : "circle-ban-sign",
          tone: server.blocked ? "warning" : server.sandboxEnabled ? "success" : "danger",
          detail: server.blocked
            ? "Blocked"
            : !current.srtAvailable
              ? "Sandbox unavailable"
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

        const remoteRows: ComposerPillRow[] = remote.map((server) => ({
          id: `block:${server.name}`,
          label: server.name,
          icon: server.blocked ? "circle-ban-sign" : "mcp",
          tone: server.blocked ? "danger" : "warning",
          detail: server.blocked ? "Blocked" : "Allowed (remote)",
          run: () =>
            void runAction(
              server.blocked ? `unblock ${server.name}` : `block ${server.name}`,
              () => rpc().blockServer({ name: server.name, blocked: !server.blocked }, opts),
            ),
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
            ...remoteRows,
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
      if (current.showHeaderButton === false || current.servers.length === 0) return undefined;
      const { label, title, anyProtected } = titlebarSummary(current);
      const canToggleLocal = current.srtAvailable && current.localCount > 0;
      const canToggleRemote = current.remoteCount > 0;
      const blockedLocal = current.servers.filter((s) => s.sandboxable && s.blocked).length;
      const blockedRemote = current.servers.filter((s) => !s.sandboxable && s.blocked).length;

      return {
        id: "mcp-sandbox",
        label,
        title,
        icon: "mcp" as const,
        busy: busy(),
        pressed: anyProtected,
        run:
          canToggleLocal || canToggleRemote
            ? () => {
                const opts = rpcOptions();
                void runAction(
                  anyProtected ? "disable all MCP protection" : "protect all MCP servers",
                  async () => {
                    let lastRes: unknown;
                    let ranCount = 0;
                    if (anyProtected) {
                      if (canToggleLocal && current.sandboxedCount > 0) {
                        lastRes = await rpc().disableAllLocal({}, opts);
                        ranCount++;
                        if (!parseActionResult(lastRes).ok) return lastRes;
                      }
                      if (blockedLocal > 0) {
                        lastRes = await rpc().unblockAll({}, opts);
                        ranCount++;
                      } else if (blockedRemote > 0) {
                        lastRes = await rpc().unblockAllRemote({}, opts);
                        ranCount++;
                      }
                      if (ranCount > 1) {
                        const parsed = parseActionResult(lastRes);
                        if (parsed.ok) {
                          return { ...parsed, message: "Disabled protection for all MCP servers" };
                        }
                      }
                      return lastRes;
                    }
                    if (canToggleLocal) {
                      lastRes = await rpc().enableAllLocal({}, opts);
                      ranCount++;
                      if (!parseActionResult(lastRes).ok) return lastRes;
                    }
                    if (canToggleRemote) {
                      lastRes = await rpc().blockAllRemote({}, opts);
                      ranCount++;
                    }
                    if (ranCount > 1) {
                      const parsed = parseActionResult(lastRes);
                      if (parsed.ok) {
                        return {
                          ...parsed,
                          message: "Protected all MCP servers (sandboxed local, blocked remote)",
                        };
                      }
                    }
                    return lastRes;
                  },
                );
              }
            : () => ctx.layout.settings(ctx.id),
      };
    });

    ctx.add(Command, {
      id: "mcp-sandbox.enable-all",
      title: "MCP Sandbox: Sandbox all local servers",
      description: "Apply sandbox rules to all configured local MCP servers",
      run: () =>
        void runAction("sandbox all local MCP servers", () =>
          rpc().enableAllLocal({}, rpcOptions()),
        ),
    });

    ctx.add(Command, {
      id: "mcp-sandbox.disable-all",
      title: "MCP Sandbox: Unsandbox all local servers",
      description: "Remove sandbox rules from all local MCP servers",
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
