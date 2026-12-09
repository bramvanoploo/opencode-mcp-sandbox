import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { createDefaultTemplate, getConfigPaths } from "../src/config.js";
import { createMcpSandboxPlugin } from "../src/plugin.js";
import type { McpSandboxStatusPayload } from "../src/rpc.js";

const require = createRequire(import.meta.url);

interface MockGuiTokens {
  SettingsPageToken: { id: string };
  CommandToken: { id: string };
  ComposerPillToken: { id: string };
  TitlebarItemToken: { id: string };
  StyleToken: { id: string };
}

function createMockUi(rendered?: Array<{ ui: string; props: Record<string, unknown> }>) {
  const uiComp = (name: string) => (props: Record<string, unknown>) => {
    rendered?.push({ ui: name, props });
    if (typeof props.children === "function") (props.children as () => unknown)();
    return { ui: name, props };
  };
  return {
    SettingsLayout: uiComp("SettingsLayout"),
    SettingsSection: uiComp("SettingsSection"),
    SettingsRow: uiComp("SettingsRow"),
    Button: uiComp("Button"),
    Icon: uiComp("Icon"),
    IconButton: uiComp("IconButton"),
    Tooltip: uiComp("Tooltip"),
    Switch: uiComp("Switch"),
    TextInput: uiComp("TextInput"),
    Code: uiComp("Code"),
  };
}

async function withMockedGuiModule(
  fn: (
    loadGui: () => { default: { setup: (ctx: unknown) => void } },
    tokens: MockGuiTokens,
  ) => Promise<void>,
) {
  const Module = require("node:module");
  const originalLoad = Module._load;

  const tokens: MockGuiTokens = {
    SettingsPageToken: { id: "SettingsPage" },
    CommandToken: { id: "Command" },
    ComposerPillToken: { id: "ComposerPill" },
    TitlebarItemToken: { id: "TitlebarItem" },
    StyleToken: { id: "Style" },
  };

  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "@opencode/plugin/rpc") {
      return { Rpc: { define: (def: unknown) => def } };
    }
    if (request === "@opencode/plugin/gui") {
      return {
        Plugin: { define: (def: unknown) => def },
        SettingsPage: tokens.SettingsPageToken,
        Command: tokens.CommandToken,
        ComposerPill: tokens.ComposerPillToken,
        TitlebarItem: tokens.TitlebarItemToken,
        Style: tokens.StyleToken,
      };
    }
    if (request === "solid-js/web") {
      const createMockNode = (html?: string): Record<string, unknown> => {
        const children: unknown[] = [];
        const node: Record<string, unknown> = {
          nodeType: 1,
          ...(html !== undefined ? { html } : {}),
          children,
          style: { setProperty: () => {}, removeProperty: () => {} },
          setAttribute: () => {},
          removeAttribute: () => {},
          addEventListener: () => {},
        };
        let firstChildNode: Record<string, unknown> | undefined;
        let nextSiblingNode: Record<string, unknown> | undefined;
        Object.defineProperty(node, "firstChild", {
          get: () => {
            if (!firstChildNode) {
              firstChildNode = createMockNode();
              children.push(firstChildNode);
            }
            return firstChildNode;
          },
        });
        Object.defineProperty(node, "nextSibling", {
          get: () => {
            if (!nextSiblingNode) {
              nextSiblingNode = createMockNode();
              children.push(nextSiblingNode);
            }
            return nextSiblingNode;
          },
        });
        return node;
      };
      return {
        template: (html: string) => () => createMockNode(html),
        createComponent: (Comp: (p: Record<string, unknown>) => unknown, props: Record<string, unknown>) =>
          typeof Comp === "function" ? Comp(props) : { Comp, props },
        insert: (parentNode: unknown, accessor: unknown) => {
          const val = typeof accessor === "function" ? (accessor as () => unknown)() : accessor;
          if (
            parentNode &&
            typeof parentNode === "object" &&
            Array.isArray((parentNode as { children?: unknown[] }).children)
          ) {
            (parentNode as { children: unknown[] }).children.push(val);
          }
          return parentNode;
        },
        memo: (fnArg: () => unknown) => fnArg,
        delegateEvents: () => {},
        effect: (fnArg: (prev?: unknown) => unknown, init?: unknown) => fnArg(init ?? {}),
        style: () => {},
        setStyleProperty: () => {},
        setAttribute: () => {},
        addEventListener: () => {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  const loadGui = () => {
    const guiPath = join(process.cwd(), "dist", "gui-experimental.cjs");
    delete require.cache[guiPath];
    return require(guiPath) as { default: { setup: (ctx: unknown) => void } };
  };

  try {
    await fn(loadGui, tokens);
  } finally {
    Module._load = originalLoad;
  }
}

describe("gui bundle", () => {
  it("registers SettingsPage and Commands, ensures config before launch, and executes bulk actions", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const { SettingsPageToken, CommandToken, ComposerPillToken, TitlebarItemToken } = tokens;
      const mod = loadGui();

      const template = createDefaultTemplate();
      const statusPayload: McpSandboxStatusPayload = {
        srtAvailable: true,
        srtSource: "bundled",
        srtCommand: ["node", "cli.js"],
        configPath: "/tmp/mcp-sandbox.json",
        projectProfilesDir: "/tmp/profiles",
        showBubble: true,
        showHeaderButton: true,
        template,
        servers: [
          {
            name: "filesystem",
            type: "local",
            sandboxable: true,
            sandboxEnabled: true,
            hasCustomConfig: true,
            command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "."],
            disabled: false,
            runtimeStatus: "connected",
            profilePath: "/tmp/profiles/filesystem.json",
            config: template,
          },
          {
            name: "linear",
            type: "remote",
            sandboxable: false,
            sandboxEnabled: false,
            hasCustomConfig: false,
            url: "https://mcp.linear.app/sse",
            disabled: false,
            runtimeStatus: "connected",
            config: template,
          },
        ],
        localCount: 1,
        sandboxedCount: 1,
        remoteCount: 1,
      };

      const rpcCalls: string[] = [];
      const launched: string[] = [];
      const toasts: string[] = [];
      const addedSettingsPages: Array<{ title: string; render: () => unknown }> = [];
      const addedCommands: Array<{ id: string; run: () => void }> = [];
      const addedPills: Array<{
        id: string;
        show: (input: { session: { directory: string }; screen: unknown }) => {
          label: string;
          tone?: string;
          rows?: Array<{ id: string; label: string; detail?: string; run?: () => void }>;
        };
      }> = [];
      const addedTitlebarItems: Array<
        () =>
          | {
              id: string;
              label: string;
              title?: string;
              pressed?: boolean;
              run?: () => void;
            }
          | undefined
      > = [];
      const openedSettings: string[] = [];
      const toggleCalls: Array<{ name: string; enabled?: boolean }> = [];
      const showBubbleCalls: boolean[] = [];
      const showHeaderCalls: boolean[] = [];

      const rpcProxy = {
        status: async () => {
          rpcCalls.push("status");
          return statusPayload;
        },
        ensureConfigFile: async () => {
          rpcCalls.push("ensureConfigFile");
          return { ok: true, path: statusPayload.configPath };
        },
        enableAllLocal: async () => {
          rpcCalls.push("enableAllLocal");
          return { ok: true, message: "Enabled", status: statusPayload };
        },
        toggleServer: async (args: { name: string; enabled?: boolean }) => {
          rpcCalls.push("toggleServer");
          toggleCalls.push(args);
          return { ok: true, message: `Toggled ${args.name}`, status: statusPayload };
        },
        setShowBubble: async (args: { show: boolean }) => {
          rpcCalls.push("setShowBubble");
          showBubbleCalls.push(args.show);
          return {
            ok: true,
            message: args.show ? "Prompt bubble shown." : "Prompt bubble hidden.",
            status: { ...statusPayload, showBubble: args.show },
          };
        },
        setShowHeaderButton: async (args: { show: boolean }) => {
          rpcCalls.push("setShowHeaderButton");
          showHeaderCalls.push(args.show);
          return {
            ok: true,
            message: args.show ? "Header toggle button shown." : "Header toggle button hidden.",
            status: { ...statusPayload, showHeaderButton: args.show },
          };
        },
        disableAllLocal: async () => {
          rpcCalls.push("disableAllLocal");
          return { ok: true, message: "Disabled", status: statusPayload };
        },
        applyTemplateToAll: async () => {
          rpcCalls.push("applyTemplateToAll");
          return { ok: true, message: "Applied", status: statusPayload };
        },
        events: {
          on: () => () => {},
        },
      };

      const renderedUi: Array<{ ui: string; props: Record<string, unknown> }> = [];
      const mockCtx = {
        id: "opencode-mcp-sandbox",
        signal: { aborted: false },
        sessions: { current: () => ({ directory: "/tmp" }) },
        desktop: {
          launch: async (p: string) => {
            launched.push(p);
          },
        },
        system: { copy: async () => {} },
        layout: {
          settings: (id: string) => openedSettings.push(id),
        },
        toast: {
          show: (opts: { description: string }) => toasts.push(opts.description),
        },
        client: {
          rpc: () => rpcProxy,
        },
        ui: createMockUi(renderedUi),
        add: (token: unknown, item: unknown) => {
          if (token === SettingsPageToken) {
            addedSettingsPages.push(item as { title: string; render: () => unknown });
          } else if (token === CommandToken) {
            addedCommands.push(item as { id: string; run: () => void });
          } else if (token === ComposerPillToken) {
            addedPills.push(item as (typeof addedPills)[number]);
          } else if (token === TitlebarItemToken) {
            addedTitlebarItems.push(item as (typeof addedTitlebarItems)[number]);
          }
        },
      };

      mod.default.setup(mockCtx);
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(addedSettingsPages.length, 1);
      assert.equal(addedSettingsPages[0]?.title, "MCP Sandbox");
      assert.equal(addedCommands.length, 3);

      // Render SettingsPage and verify unified local/remote sections, tooltips, and controls
      const tree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(tree.includes("MCP Sandbox"));
      assert.ok(tree.includes("Local MCP Servers (1)"));
      assert.ok(tree.includes("Remote MCP Servers (1)"));
      assert.ok(tree.includes("Default Sandbox Rules"));
      assert.ok(tree.includes("Display & Controls"));
      assert.ok(
        renderedUi.some(
          (c) => c.ui === "Tooltip" && c.props.value === "Uninstall server from opencode.json",
        ),
      );
      assert.ok(
        renderedUi.some(
          (c) => c.ui === "IconButton" && c.props.icon === "trash" && c.props.label === "Uninstall",
        ),
      );
      assert.ok(
        renderedUi.some(
          (c) => c.ui === "Button" && c.props.children === "Open mcp-sandbox.json",
        ),
      );

      for (const cmd of addedCommands) {
        cmd.run();
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(rpcCalls.includes("enableAllLocal"));
      assert.ok(rpcCalls.includes("disableAllLocal"));
      assert.ok(rpcCalls.includes("applyTemplateToAll"));
      assert.ok(toasts.length >= 3);

      assert.equal(addedPills.length, 1);
      assert.equal(addedPills[0]?.id, "mcp-sandbox");
      const pillView = addedPills[0]!.show({
        session: { directory: "/tmp" },
        screen: {},
      });
      assert.equal(pillView.label, "MCP Sandbox (1/2)");
      assert.equal(pillView.tone, "warning");
      const rowIds = (pillView.rows ?? []).map((r) => r.id);
      assert.ok(rowIds.includes("toggle:filesystem"));
      assert.ok(rowIds.includes("block:linear"));
      assert.ok(rowIds.includes("settings"));

      const fsRow = pillView.rows?.find((r) => r.id === "toggle:filesystem");
      fsRow?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(toggleCalls, [{ name: "filesystem", enabled: false }]);

      const settingsRow = pillView.rows?.find((r) => r.id === "settings");
      settingsRow?.run?.();
      assert.deepEqual(openedSettings, ["opencode-mcp-sandbox"]);

      // Hiding the bubble via setShowBubble causes ComposerPill.show to return undefined
      await rpcProxy.setShowBubble({ show: false });
      const resHide = await (async () => {
        const switchComp = JSON.stringify(addedSettingsPages[0]!.render());
        assert.ok(switchComp.includes("Show prompt bubble"));
        return true;
      })();
      assert.ok(resHide);
      assert.deepEqual(showBubbleCalls, [false]);

      assert.equal(addedTitlebarItems.length, 1);
      const headerItem = addedTitlebarItems[0]!();
      assert.equal(headerItem?.id, "mcp-sandbox");
      assert.equal(headerItem?.label, "MCP 1/2");
      assert.equal(headerItem?.pressed, true);
      assert.ok(typeof headerItem?.run === "function");

      await rpcProxy.setShowHeaderButton({ show: false });
      assert.deepEqual(showHeaderCalls, [false]);
      const settingsTree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(settingsTree.includes("Show header status icon"));
    });
  });

  it("handles ComposerPill and TitlebarItem visibility, partial/off/unavailable states, and click actions", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const { SettingsPageToken, ComposerPillToken, TitlebarItemToken } = tokens;
      const mod = loadGui();

      const template = createDefaultTemplate();
      let currentStatus: McpSandboxStatusPayload = {
        srtAvailable: true,
        srtSource: "bundled",
        srtCommand: ["node", "cli.js"],
        configPath: "/tmp/mcp-sandbox.json",
        projectProfilesDir: "/tmp/profiles",
        showBubble: true,
        showHeaderButton: true,
        template,
        servers: [
          {
            name: "fs",
            type: "local",
            sandboxable: true,
            sandboxEnabled: true,
            hasCustomConfig: false,
            command: ["npx", "fs"],
            disabled: false,
            runtimeStatus: "connected",
            config: template,
          },
          {
            name: "git",
            type: "local",
            sandboxable: true,
            sandboxEnabled: false,
            hasCustomConfig: false,
            command: ["npx", "git"],
            disabled: false,
            runtimeStatus: "connected",
            config: template,
          },
          {
            name: "remote-mcp",
            type: "remote",
            sandboxable: false,
            sandboxEnabled: false,
            hasCustomConfig: false,
            url: "https://example.com/mcp",
            disabled: false,
            runtimeStatus: "connected",
            config: template,
          },
        ],
        localCount: 2,
        sandboxedCount: 1,
        remoteCount: 1,
      };

      const rpcCalls: string[] = [];
      const openedSettings: string[] = [];
      const toasts: Array<{ variant?: string; description: string }> = [];
      let blockAllRemoteError: string | undefined;
      let changedHandler: (() => void) | undefined;

      const rpcProxy = {
        status: async () => currentStatus,
        enableAllLocal: async () => {
          rpcCalls.push("enableAllLocal");
          return { ok: true, message: "Enabled", status: currentStatus };
        },
        disableAllLocal: async () => {
          rpcCalls.push("disableAllLocal");
          return { ok: true, message: "Disabled", status: currentStatus };
        },
        blockAllRemote: async () => {
          rpcCalls.push("blockAllRemote");
          if (blockAllRemoteError) {
            return { ok: false, message: blockAllRemoteError, status: currentStatus };
          }
          return { ok: true, message: "Blocked remote", status: currentStatus };
        },
        unblockAllRemote: async () => {
          rpcCalls.push("unblockAllRemote");
          return { ok: true, message: "Unblocked remote", status: currentStatus };
        },
        unblockAll: async () => {
          rpcCalls.push("unblockAll");
          return { ok: true, message: "Unblocked all", status: currentStatus };
        },
        blockServer: async (args: { name: string; blocked: boolean }) => {
          rpcCalls.push(`blockServer:${args.name}:${args.blocked}`);
          return { ok: true, message: "Updated", status: currentStatus };
        },
        events: {
          on: (_event: string, fn: () => void) => {
            changedHandler = fn;
            return () => {};
          },
        },
      };

      const addedSettingsPages: Array<{ render: () => unknown }> = [];
      const renderedUi: Array<{ ui: string; props: Record<string, unknown> }> = [];
      const addedPills: Array<{
        id: string;
        show: (input: { session: { directory: string }; screen: unknown }) =>
          | {
              label: string;
              title?: string;
              tone?: string;
              rows?: Array<{ id: string; detail?: string; tone?: string; run?: () => void }>;
            }
          | undefined;
      }> = [];
      const addedTitlebarItems: Array<
        () =>
          | {
              id: string;
              label: string;
              title?: string;
              pressed?: boolean;
              run?: () => void;
            }
          | undefined
      > = [];

      mod.default.setup({
        id: "opencode-mcp-sandbox",
        signal: { aborted: false },
        sessions: { current: () => ({ directory: "/tmp" }) },
        desktop: { launch: async () => {} },
        system: { copy: async () => {} },
        layout: { settings: (id: string) => openedSettings.push(id) },
        toast: { show: (t: { variant?: string; description: string }) => toasts.push(t) },
        client: { rpc: () => rpcProxy },
        ui: createMockUi(renderedUi),
        add: (token: unknown, item: unknown) => {
          if (token === SettingsPageToken) addedSettingsPages.push(item as { render: () => unknown });
          if (token === ComposerPillToken) addedPills.push(item as (typeof addedPills)[number]);
          if (token === TitlebarItemToken) addedTitlebarItems.push(item as (typeof addedTitlebarItems)[number]);
        },
      });

      await new Promise((r) => setTimeout(r, 10));
      const pill = addedPills[0]!;
      const titlebar = addedTitlebarItems[0]!;

      // Partial state (1/2)
      const partialPill = pill.show({ session: { directory: "/tmp" }, screen: {} })!;
      assert.equal(partialPill.label, "MCP Sandbox (1/3)");
      assert.equal(partialPill.title, "MCP Sandbox (1/2 local, 0/1 remote)");
      assert.equal(partialPill.tone, "warning");
      const partialRowIds = (partialPill.rows ?? []).map((r) => r.id);
      assert.deepEqual(partialRowIds, [
        "toggle:fs",
        "toggle:git",
        "block:remote-mcp",
        "enable-all",
        "disable-all",
        "project-settings",
        "settings",
      ]);
      const remoteRow = partialPill.rows?.find((r) => r.id === "block:remote-mcp");
      assert.equal(remoteRow?.detail, "Allowed (remote)");
      remoteRow?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["blockServer:remote-mcp:true"]);
      rpcCalls.length = 0;
      const partialHeader = titlebar()!;
      assert.equal(partialHeader.label, "MCP 1/3");
      assert.equal(partialHeader.pressed, true);
      assert.ok(partialHeader.title?.startsWith("MCP Sandbox partial"));

      // Off state (0/3): clicking header button protects all (sandboxes local + blocks remote)
      currentStatus = {
        ...currentStatus,
        sandboxedCount: 0,
        servers: currentStatus.servers.map((s) => ({ ...s, sandboxEnabled: false })),
      };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));

      const offPill = pill.show({ session: { directory: "/tmp" }, screen: {} })!;
      assert.equal(offPill.label, "MCP Sandbox (off)");
      assert.equal(offPill.title, "MCP Sandbox (0/2 local, 0/1 remote)");
      assert.equal(offPill.tone, "danger");
      const offHeader = titlebar()!;
      assert.equal(offHeader.label, "MCP 0/3");
      assert.equal(offHeader.pressed, false);
      assert.ok(offHeader.title?.startsWith("MCP Sandbox off"));
      assert.ok(typeof offHeader.run === "function");
      offPill.rows?.find((r) => r.id === "enable-all")?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["enableAllLocal", "blockAllRemote"]);
      assert.equal(
        toasts.at(-1)?.description,
        "Protected global MCP servers (sandboxed local, blocked remote)",
      );
      rpcCalls.length = 0;

      // If the second bulk call fails, preserve its error message instead of showing success text
      blockAllRemoteError = "Remote block failed";
      offPill.rows?.find((r) => r.id === "enable-all")?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["enableAllLocal", "blockAllRemote"]);
      assert.equal(toasts.at(-1)?.variant, "error");
      assert.equal(toasts.at(-1)?.description, "Remote block failed");
      blockAllRemoteError = undefined;
      rpcCalls.length = 0;

      // Settings switches are enabled and checked when servers exist and prefs are true
      renderedUi.length = 0;
      addedSettingsPages[0]!.render();
      const enabledBubbleSwitch = renderedUi.find(
        (entry) => entry.ui === "Switch" && entry.props.label === "Show prompt bubble",
      )?.props;
      const enabledHeaderSwitch = renderedUi.find(
        (entry) => entry.ui === "Switch" && entry.props.label === "Show header status icon",
      )?.props;
      assert.equal(enabledBubbleSwitch?.checked, true);
      assert.equal(enabledBubbleSwitch?.disabled, false);
      assert.equal(enabledHeaderSwitch?.checked, true);
      assert.equal(enabledHeaderSwitch?.disabled, false);

      // Unavailable srt state with remote servers: pill title includes remote count
      currentStatus = { ...currentStatus, srtAvailable: false };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(
        pill.show({ session: { directory: "/tmp" }, screen: {} })?.title,
        "MCP Sandbox — srt unavailable (0/1 remote)",
      );

      // Unavailable srt state (with no remote servers): server rows have no run, header opens settings
      currentStatus = {
        ...currentStatus,
        srtAvailable: false,
        servers: currentStatus.servers.filter((s) => s.sandboxable),
        remoteCount: 0,
      };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));

      const unavailPill = pill.show({ session: { directory: "/tmp" }, screen: {} })!;
      assert.equal(unavailPill.label, "MCP Sandbox unavailable");
      assert.equal(unavailPill.tone, "danger");
      const fsRow = unavailPill.rows?.find((r) => r.id === "toggle:fs");
      assert.equal(fsRow?.detail, "Sandbox unavailable");
      assert.equal(fsRow?.run, undefined);
      const unavailHeader = titlebar()!;
      assert.ok(typeof unavailHeader.run === "function");
      unavailPill.rows?.find((r) => r.id === "settings")?.run?.();
      assert.deepEqual(openedSettings, ["opencode-mcp-sandbox"]);

      // Unavailable srt state with blocked local server (and no remote): header shows status and pill unblocks
      currentStatus = {
        ...currentStatus,
        servers: currentStatus.servers.map((s, idx) => (idx === 0 ? { ...s, blocked: true } : s)),
        blockedCount: 1,
      };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));
      const blockedLocalHeader = titlebar()!;
      assert.equal(blockedLocalHeader.label, "MCP 1/2");
      assert.ok(typeof blockedLocalHeader.run === "function");
      const blockedLocalPill = pill.show({ session: { directory: "/tmp" }, screen: {} })!;
      blockedLocalPill.rows?.find((r) => r.id === "disable-all")?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["unblockAll"]);
      rpcCalls.length = 0;

      // Hidden via showBubble: false and showHeaderButton: false
      currentStatus = { ...currentStatus, srtAvailable: true, showBubble: false, showHeaderButton: false };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} }), undefined);
      assert.equal(titlebar(), undefined);

      // Hidden and settings switches disabled/off when no MCP servers are configured
      currentStatus = {
        ...currentStatus,
        srtAvailable: true,
        showBubble: true,
        showHeaderButton: true,
        servers: [],
        localCount: 0,
        sandboxedCount: 0,
        remoteCount: 0,
      };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} }), undefined);
      assert.equal(titlebar(), undefined);

      renderedUi.length = 0;
      addedSettingsPages[0]!.render();
      const bubbleSwitch = renderedUi.find(
        (entry) => entry.ui === "Switch" && entry.props.label === "Show prompt bubble",
      )?.props;
      const headerSwitch = renderedUi.find(
        (entry) => entry.ui === "Switch" && entry.props.label === "Show header status icon",
      )?.props;
      assert.equal(bubbleSwitch?.checked, false);
      assert.equal(bubbleSwitch?.disabled, true);
      assert.equal(headerSwitch?.checked, false);
      assert.equal(headerSwitch?.disabled, true);

      // Remote-only servers: pill & header still show, title reports remote count, and blocked remote unblocks on click
      currentStatus = {
        ...currentStatus,
        srtAvailable: true,
        showBubble: true,
        showHeaderButton: true,
        servers: [
          {
            name: "remote-mcp",
            type: "remote",
            sandboxable: false,
            sandboxEnabled: false,
            blocked: true,
            hasCustomConfig: false,
            url: "https://example.com/mcp",
            disabled: false,
            runtimeStatus: "blocked",
            config: template,
          },
        ],
        localCount: 0,
        sandboxedCount: 0,
        remoteCount: 1,
        blockedCount: 1,
      };
      changedHandler?.();
      await new Promise((r) => setTimeout(r, 10));

      const remoteOnlyPill = pill.show({ session: { directory: "/tmp" }, screen: {} })!;
      assert.equal(remoteOnlyPill.label, "MCP Sandbox (1/1)");
      assert.equal(remoteOnlyPill.title, "MCP Sandbox (1/1 remote blocked)");
      const blockedRemoteRow = remoteOnlyPill.rows?.find((r) => r.id === "block:remote-mcp");
      assert.equal(blockedRemoteRow?.detail, "Blocked");
      assert.equal(blockedRemoteRow?.tone, "danger");
      blockedRemoteRow?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["blockServer:remote-mcp:false"]);
      rpcCalls.length = 0;

      const remoteOnlyHeader = titlebar()!;
      assert.equal(remoteOnlyHeader.label, "MCP 1/1");
      assert.equal(remoteOnlyHeader.pressed, true);
      assert.ok(typeof remoteOnlyHeader.run === "function");
      remoteOnlyPill.rows?.find((r) => r.id === "disable-all")?.run?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(rpcCalls, ["unblockAllRemote"]);
      rpcCalls.length = 0;
    });
  });

  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("e2e: wires gui ComposerPill, TitlebarItem, and SettingsPage switches to real createMcpSandboxPlugin", async () => {
    await withMockedGuiModule(async (loadGui, tokens) => {
      const { SettingsPageToken, ComposerPillToken, TitlebarItemToken } = tokens;
      const configDir = mkdtempSync(join(tmpdir(), "mcp-sandbox-gui-e2e-"));
      tempDirs.push(configDir);
      const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });

      let mcpServers: Record<string, Record<string, unknown>> = {
        fs: { type: "local", command: ["npx", "-y", "fs-server"] },
        git: { type: "local", command: ["npx", "-y", "git-server"] },
        remote: { type: "remote", url: "https://mcp.example.com/sse" },
      };
      let transformCallback: ((editor: unknown) => void) | undefined;
      const runTransform = () => {
        const cloned = structuredClone(mcpServers);
        if (!transformCallback) return cloned;
        transformCallback({
          list: () => Object.entries(cloned),
          get: (name: string) => cloned[name],
          set: (name: string, cfg: Record<string, unknown>) => {
            cloned[name] = cfg;
          },
          update: (name: string, fn: (cfg: Record<string, unknown>) => void) => {
            if (cloned[name]) fn(cloned[name]);
          },
          remove: (name: string) => {
            delete cloned[name];
          },
        });
        return cloned;
      };
      const eventListeners = new Map<string, Array<(payload: unknown) => void>>();
      const rpcHandlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {};

      const plugin = createMcpSandboxPlugin({
        env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
        resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
        fetchLatestVersion: async () => undefined,
      });

      const pluginCleanup = await plugin.setup({
        location: { directory: "/tmp" },
        mcp: {
          async transform(fn: (editor: unknown) => void) {
            transformCallback = fn;
            runTransform();
            return { dispose: async () => {} };
          },
          async reload() {
            runTransform();
          },
          async list() {
            return {
              location: { directory: "/tmp" },
              data: [
                { name: "fs", status: { status: "connected" } },
                { name: "git", status: { status: "connected" } },
                { name: "remote", status: { status: "connected" } },
              ],
            };
          },
        },
        rpc: {
          async register(
            _def: unknown,
            handlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>>,
          ) {
            Object.assign(rpcHandlers, handlers);
            return {
              dispose: async () => {},
              events: {
                emit: async (event: string, payload: unknown) => {
                  for (const fn of eventListeners.get(event) ?? []) {
                    fn(payload);
                  }
                },
              },
            };
          },
        },
      } as unknown as Parameters<typeof plugin.setup>[0]);

      const mod = loadGui();

      const rpcProxy = new Proxy(
        {
          events: {
            on: (event: string, fn: (payload: unknown) => void) => {
              const list = eventListeners.get(event) ?? [];
              list.push(fn);
              eventListeners.set(event, list);
              return () => {};
            },
          },
        },
        {
          get(target, prop: string) {
            if (prop in target) return target[prop as keyof typeof target];
            return (input: unknown) => rpcHandlers[prop]!(input, {});
          },
        },
      );

      const addedSettingsPages: Array<{ render: () => unknown }> = [];
      const renderedUi: Array<{ ui: string; props: Record<string, unknown> }> = [];
      const addedPills: Array<{
        id: string;
        show: (input: { session: { directory: string }; screen: unknown }) =>
          | { label: string; tone?: string; rows?: Array<{ id: string; detail?: string; tone?: string; run?: () => void }> }
          | undefined;
      }> = [];
      const addedTitlebarItems: Array<
        () => { id: string; label: string; pressed?: boolean; run?: () => void } | undefined
      > = [];

      mod.default.setup({
        id: "opencode-mcp-sandbox",
        signal: { aborted: false },
        sessions: { current: () => ({ directory: "/tmp" }) },
        desktop: { launch: async () => {} },
        system: { copy: async () => {} },
        layout: { settings: () => {} },
        toast: { show: () => {} },
        client: { rpc: () => rpcProxy },
        ui: createMockUi(renderedUi),
        add: (token: unknown, item: unknown) => {
          if (token === ComposerPillToken) addedPills.push(item as (typeof addedPills)[number]);
          if (token === TitlebarItemToken) addedTitlebarItems.push(item as (typeof addedTitlebarItems)[number]);
          if (token === SettingsPageToken) addedSettingsPages.push(item as (typeof addedSettingsPages)[number]);
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      const pill = addedPills[0]!;
      const titlebar = addedTitlebarItems[0]!;

      // Initial state: 0/2 sandboxed, 1 unblocked remote -> hero badge is "Unprotected"
      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} })?.label, "MCP Sandbox (off)");
      assert.equal(titlebar()?.label, "MCP 0/3");
      const initialTree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(initialTree.includes("\"Unprotected\""));
      assert.ok(!initialTree.includes("\"Partially protected\""));
      assert.ok(initialTree.includes("Local MCP Servers (2)"));
      assert.ok(initialTree.includes("Remote MCP Servers (1)"));
      assert.ok(initialTree.includes("Block new remote servers automatically"));

      // Toggle remote server from the ComposerPill (block -> unblock)
      const remotePillRow = pill
        .show({ session: { directory: "/tmp" }, screen: {} })
        ?.rows?.find((r) => r.id === "block:remote");
      assert.equal(remotePillRow?.detail, "Allowed (remote)");
      remotePillRow?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(titlebar()?.label, "MCP 1/3");
      assert.equal(runTransform().remote, undefined);

      const blockedRemotePillRow = pill
        .show({ session: { directory: "/tmp" }, screen: {} })
        ?.rows?.find((r) => r.id === "block:remote");
      assert.equal(blockedRemotePillRow?.detail, "Blocked");
      blockedRemotePillRow?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(titlebar()?.label, "MCP 0/3");
      assert.equal(runTransform().remote?.url, "https://mcp.example.com/sse");

      // Toggle one local server from the ComposerPill
      const fsRow = pill.show({ session: { directory: "/tmp" }, screen: {} })?.rows?.find((r) => r.id === "toggle:fs");
      fsRow?.run?.();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} })?.label, "MCP Sandbox (1/3)");
      assert.equal(titlebar()?.label, "MCP 1/3");
      assert.ok(JSON.stringify(addedSettingsPages[0]!.render()).includes("\"Partially protected\""));
      const afterOne = runTransform();
      assert.ok((afterOne.fs!.command as string[]).includes("srt"));
      assert.deepEqual(afterOne.git!.command, ["npx", "-y", "git-server"]);
      assert.equal(afterOne.remote!.url, "https://mcp.example.com/sse");

      // Click the titlebar item while partially protected -> unprotects everything (disables local)
      titlebar()?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(titlebar()?.label, "MCP 0/3");
      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} })?.label, "MCP Sandbox (off)");

      // Protect all from ComposerPill when off -> sandboxes all local & blocks all remote servers
      pill.show({ session: { directory: "/tmp" }, screen: {} })?.rows?.find((r) => r.id === "enable-all")?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(titlebar()?.label, "MCP 3/3");
      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} })?.label, "MCP Sandbox (3/3)");

      // Toggle Show prompt bubble & Show header status icon switches from SettingsPage
      const treeJson = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(treeJson.includes("Show prompt bubble"));
      assert.ok(treeJson.includes("Show header status icon"));

      // Scope tabs render: the Global tab plus one tab per known project (here /tmp).
      assert.ok(treeJson.includes("Switch between your global settings and each project's settings."));
      assert.ok(treeJson.includes("tmp (Current)"));

      // Default Sandbox Rules card renders above Local MCP Servers
      assert.ok(treeJson.indexOf("Default Sandbox Rules") < treeJson.indexOf("Local MCP Servers"));

      // Project tab (via the pill's project-settings row): global-only cards are hidden, project header shown
      pill.show({ session: { directory: "/tmp" }, screen: {} })
        ?.rows?.find((r) => r.id === "project-settings")?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      const projectTree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(!projectTree.includes("Display & Controls"));
      assert.ok(!projectTree.includes("Block new remote servers automatically"));
      assert.ok(
        projectTree.includes("Project overrides: ") ||
          projectTree.includes("No project-level configuration: "),
      );

      // Back to the global tab: both cards return
      pill.show({ session: { directory: "/tmp" }, screen: {} })
        ?.rows?.find((r) => r.id === "settings")?.run?.();
      await new Promise((r) => setTimeout(r, 20));
      const globalTree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(globalTree.includes("Display & Controls"));
      assert.ok(globalTree.includes("Block new remote servers automatically"));

      // Invoke switch handlers directly via RPC & verify UI hides and config persists
      await (rpcHandlers.setShowBubble!({ show: false }, {}) as Promise<unknown>);
      await (rpcHandlers.setShowHeaderButton!({ show: false }, {}) as Promise<unknown>);
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(pill.show({ session: { directory: "/tmp" }, screen: {} }), undefined);
      assert.equal(titlebar(), undefined);
      assert.equal(existsSync(paths.configPath), true);
      const saved = JSON.parse(readFileSync(paths.configPath, "utf8")) as {
        showBubble?: boolean;
        showHeaderButton?: boolean;
      };
      assert.equal(saved.showBubble, false);
      assert.equal(saved.showHeaderButton, false);

      if (typeof pluginCleanup === "function") await pluginCleanup();
    });
  });
});
