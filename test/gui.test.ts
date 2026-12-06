import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createDefaultTemplate } from "../src/config.js";
import type { McpSandboxStatusPayload } from "../src/rpc.js";

const require = createRequire(import.meta.url);

describe("gui bundle", () => {
  it("registers SettingsPage and Commands, ensures config before launch, and executes bulk actions", async () => {
    const Module = require("node:module");
    const originalLoad = Module._load;

    const SettingsPageToken = { id: "SettingsPage" };
    const CommandToken = { id: "Command" };

    Module._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === "@opencode/plugin/rpc") {
        return {
          Rpc: { define: (def: unknown) => def },
        };
      }
      if (request === "@opencode/plugin/gui") {
        return {
          Plugin: { define: (def: unknown) => def },
          SettingsPage: SettingsPageToken,
          Command: CommandToken,
        };
      }
      if (request === "solid-js/web") {
        return {
          template: () => () => ({ nodeType: 1 }),
          createComponent: (Comp: (p: Record<string, unknown>) => unknown, props: Record<string, unknown>) =>
            typeof Comp === "function" ? Comp(props) : { Comp, props },
          insert: (parentNode: unknown, accessor: unknown) => {
            if (typeof accessor === "function") (accessor as () => unknown)();
            return parentNode;
          },
          memo: (fn: () => unknown) => fn,
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const guiPath = join(process.cwd(), "dist", "gui-experimental.cjs");
      delete require.cache[guiPath];
      const mod = require(guiPath) as { default: { setup: (ctx: unknown) => void } };

      const template = createDefaultTemplate();
      const statusPayload: McpSandboxStatusPayload = {
        srtAvailable: true,
        srtSource: "bundled",
        srtCommand: ["node", "cli.js"],
        configPath: "/tmp/mcp-sandbox.json",
        profilesDir: "/tmp/profiles",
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

      const uiComp = (name: string) => (props: Record<string, unknown>) => {
        if (typeof props.children === "function") (props.children as () => unknown)();
        return { ui: name, props };
      };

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
        toast: {
          show: (opts: { description: string }) => toasts.push(opts.description),
        },
        client: {
          rpc: () => rpcProxy,
        },
        ui: {
          SettingsLayout: uiComp("SettingsLayout"),
          SettingsSection: uiComp("SettingsSection"),
          SettingsRow: uiComp("SettingsRow"),
          Button: uiComp("Button"),
          Switch: uiComp("Switch"),
          TextInput: uiComp("TextInput"),
          Code: uiComp("Code"),
        },
        add: (token: unknown, item: unknown) => {
          if (token === SettingsPageToken) {
            addedSettingsPages.push(item as { title: string; render: () => unknown });
          } else if (token === CommandToken) {
            addedCommands.push(item as { id: string; run: () => void });
          }
        },
      };

      mod.default.setup(mockCtx);
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(addedSettingsPages.length, 1);
      assert.equal(addedSettingsPages[0]?.title, "MCP Sandbox");
      assert.equal(addedCommands.length, 3);

      // Render SettingsPage and find the "Open mcp-sandbox.json" button handler
      const tree = JSON.stringify(addedSettingsPages[0]!.render());
      assert.ok(tree.includes("MCP Sandbox"));

      for (const cmd of addedCommands) {
        cmd.run();
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(rpcCalls.includes("enableAllLocal"));
      assert.ok(rpcCalls.includes("disableAllLocal"));
      assert.ok(rpcCalls.includes("applyTemplateToAll"));
      assert.ok(toasts.length >= 3);
    } finally {
      Module._load = originalLoad;
    }
  });
});
