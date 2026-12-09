import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDefaultTemplate } from "../src/config.js";
import type { McpSandboxStatusPayload } from "../src/rpc.js";
import tuiPlugin from "../src/tui.js";

function makeStatus(overrides: Partial<McpSandboxStatusPayload> = {}): McpSandboxStatusPayload {
  const template = createDefaultTemplate();
  return {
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
        sandboxEnabled: false,
        hasCustomConfig: false,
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
    sandboxedCount: 0,
    remoteCount: 1,
    ...overrides,
  };
}

describe("tui plugin", () => {
  it("registers palette commands and runs bulk, manage, template, and status flows", async () => {
    const commands = new Map<string, { run: () => Promise<void> }>();
    const toasts: Array<{ variant?: string; message: string }> = [];
    const alerts: Array<{ title: string; message: string }> = [];
    const rpcCalls: Array<{ method: string; input: unknown }> = [];

    const selectQueue: Array<string | undefined> = [];
    const promptQueue: Array<string | undefined> = [];
    let currentStatus = makeStatus();

    const mockRpc = {
      status: async () => currentStatus,
      enableAllLocal: async (input: unknown) => {
        rpcCalls.push({ method: "enableAllLocal", input });
        return { ok: true, message: "Enabled all", status: currentStatus };
      },
      disableAllLocal: async (input: unknown) => {
        rpcCalls.push({ method: "disableAllLocal", input });
        return { ok: true, message: "Disabled all", status: currentStatus };
      },
      applyTemplateToAll: async (input: unknown) => {
        rpcCalls.push({ method: "applyTemplateToAll", input });
        return { ok: true, message: "Applied template to all", status: currentStatus };
      },
      toggleServer: async (input: unknown) => {
        rpcCalls.push({ method: "toggleServer", input });
        return { ok: true, message: "Toggled", status: currentStatus };
      },
      applyTemplateToServer: async (input: unknown) => {
        rpcCalls.push({ method: "applyTemplateToServer", input });
        return { ok: true, message: "Applied template", status: currentStatus };
      },
      updateServerConfig: async (input: unknown) => {
        rpcCalls.push({ method: "updateServerConfig", input });
        return { ok: true, message: "Saved server", status: currentStatus };
      },
      updateTemplate: async (input: unknown) => {
        rpcCalls.push({ method: "updateTemplate", input });
        return { ok: true, message: "Saved template", status: currentStatus };
      },
      applyPresetToTemplate: async (input: unknown) => {
        rpcCalls.push({ method: "applyPresetToTemplate", input });
        return { ok: true, message: "Loaded preset", status: currentStatus };
      },
      getServerLogs: async (input: unknown) => {
        rpcCalls.push({ method: "getServerLogs", input });
        return {
          ok: true,
          logPath: "/tmp/logs/filesystem.jsonl",
          sizeBytes: 120,
          allowedCount: 1,
          blockedCount: 1,
          entries: [
            { ts: Date.now(), kind: "blocked", message: "Connection blocked to evil.com:443" },
            { ts: Date.now(), kind: "allowed", message: "Sandbox active (srt)" },
          ],
        };
      },
      clearServerLogs: async (input: unknown) => {
        rpcCalls.push({ method: "clearServerLogs", input });
        return { ok: true, message: "Cleared sandbox logs" };
      },
      blockServer: async (input: unknown) => {
        rpcCalls.push({ method: "blockServer", input });
        return { ok: true, message: "Updated block state", status: currentStatus };
      },
      blockAll: async (input: unknown) => {
        rpcCalls.push({ method: "blockAll", input });
        return { ok: true, message: "Blocked all", status: currentStatus };
      },
      unblockAll: async (input: unknown) => {
        rpcCalls.push({ method: "unblockAll", input });
        return { ok: true, message: "Unblocked all", status: currentStatus };
      },
      blockAllRemote: async (input: unknown) => {
        rpcCalls.push({ method: "blockAllRemote", input });
        return { ok: true, message: "Blocked all remote", status: currentStatus };
      },
      unblockAllRemote: async (input: unknown) => {
        rpcCalls.push({ method: "unblockAllRemote", input });
        return { ok: true, message: "Unblocked all remote", status: currentStatus };
      },
      uninstallServer: async (input: unknown) => {
        rpcCalls.push({ method: "uninstallServer", input });
        return { ok: true, message: "Uninstalled server", status: currentStatus };
      },
      checkUpdates: async () => {
        rpcCalls.push({ method: "checkUpdates", input: {} });
        return currentStatus;
      },
      updatePlugin: async (input: unknown) => {
        rpcCalls.push({ method: "updatePlugin", input });
        return { ok: true, message: "Updated plugin", status: currentStatus };
      },
    };

    const mockContext: any = {
      client: {
        rpc: () => mockRpc,
      },
      keymap: {
        layer: (fn: () => { commands: Array<{ id: string; run: () => Promise<void> }> }) => {
          for (const cmd of fn().commands) {
            commands.set(cmd.id, cmd);
          }
        },
      },
      ui: {
        toast: {
          show: (opts: { variant?: string; message: string }) => toasts.push(opts),
        },
        dialog: {
          alert: async (opts: { title: string; message: string }) => {
            alerts.push(opts);
          },
          select: async () => selectQueue.shift(),
          prompt: async () => promptQueue.shift(),
          confirm: async () => true,
        },
      },
    };

    await tuiPlugin.setup(mockContext);
    assert.equal(commands.size, 10);

    // Direct palette commands
    await commands.get("mcp-sandbox.enable-all")!.run();
    await commands.get("mcp-sandbox.disable-all")!.run();
    await commands.get("mcp-sandbox.apply-template-all")!.run();
    await commands.get("mcp-sandbox.block-all")!.run();
    await commands.get("mcp-sandbox.unblock-all")!.run();
    await commands.get("mcp-sandbox.status")!.run();
    assert.equal(alerts.length, 1);
    assert.ok(alerts[0]!.message.includes("filesystem [local]"));
    assert.ok(alerts[0]!.message.includes("linear [remote]"));

    // Manage -> select remote server -> toggle block & uninstall
    selectQueue.push("server:linear", "toggle-block");
    await commands.get("mcp-sandbox.manage")!.run();
    assert.ok(rpcCalls.some((c) => c.method === "blockServer"));
    selectQueue.push("server:linear", "uninstall");
    await commands.get("mcp-sandbox.manage")!.run();
    assert.ok(rpcCalls.some((c) => c.method === "uninstallServer"));

    // Manage -> select local server -> customize -> edit all list fields + toggle booleans -> save
    selectQueue.push(
      "server:filesystem",
      "edit",
      "allowedDomains",
      "deniedDomains",
      "allowRead",
      "denyRead",
      "allowWrite",
      "denyWrite",
      "allowLocalBinding",
      "allowAllUnixSockets",
      "save",
    );
    promptQueue.push(
      "github.com, api.github.com",
      "evil.com",
      ".",
      "~/.ssh",
      "/tmp",
      ".env",
    );
    await commands.get("mcp-sandbox.manage")!.run();
    assert.ok(rpcCalls.some((c) => c.method === "updateServerConfig"));

    // Manage -> local server -> toggle, apply-template, view-json, view-logs, clear-logs
    selectQueue.push("server:filesystem", "toggle");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("server:filesystem", "apply-template");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("server:filesystem", "view-json");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("server:filesystem", "view-logs");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("server:filesystem", "clear-logs");
    await commands.get("mcp-sandbox.manage")!.run();

    // Manage -> bulk actions + edit template flow
    selectQueue.push("__enable_all__");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("__disable_all__");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("__apply_template_all__");
    await commands.get("mcp-sandbox.manage")!.run();
    selectQueue.push("__edit_template__", "edit", "save");
    await commands.get("mcp-sandbox.manage")!.run();

    // Edit template -> load preset
    selectQueue.push("preset:workspace");
    await commands.get("mcp-sandbox.edit-template")!.run();
    assert.ok(rpcCalls.some((c) => c.method === "applyPresetToTemplate"));

    // Update plugins command: up-to-date toast, then update selection
    await commands.get("mcp-sandbox.update-plugins")!.run();
    assert.ok(toasts.some((t) => t.message.includes("up to date")));

    currentStatus = makeStatus({
      selfUpdate: {
        id: "opencode-mcp-sandbox",
        packageName: "@bramvanoploo/opencode-mcp-sandbox",
        title: "opencode-mcp-sandbox",
        installedVersion: "0.7.1",
        latestVersion: "0.7.2",
        updateAvailable: true,
      },
    } as Partial<McpSandboxStatusPayload>);
    selectQueue.push("opencode-mcp-sandbox");
    await commands.get("mcp-sandbox.update-plugins")!.run();
    assert.ok(
      rpcCalls.some(
        (c) =>
          c.method === "updatePlugin" &&
          (c.input as { id?: string }).id === "opencode-mcp-sandbox",
      ),
    );

    // Manage -> empty servers -> alert
    currentStatus = makeStatus({ servers: [], localCount: 0, remoteCount: 0 });
    await commands.get("mcp-sandbox.manage")!.run();

    // Error handling in palette commands when RPC throws
    mockRpc.enableAllLocal = async () => {
      throw new Error("rpc boom");
    };
    mockRpc.disableAllLocal = async () => {
      throw new Error("rpc boom");
    };
    mockRpc.applyTemplateToAll = async () => {
      throw new Error("rpc boom");
    };
    mockRpc.status = async () => {
      throw new Error("rpc boom");
    };
    await commands.get("mcp-sandbox.enable-all")!.run();
    await commands.get("mcp-sandbox.disable-all")!.run();
    await commands.get("mcp-sandbox.apply-template-all")!.run();
    await commands.get("mcp-sandbox.edit-template")!.run();
    await commands.get("mcp-sandbox.status")!.run();
    await commands.get("mcp-sandbox.manage")!.run();

    assert.ok(toasts.some((t) => t.variant === "error"));
    assert.ok(alerts.length >= 4);
  });
});
