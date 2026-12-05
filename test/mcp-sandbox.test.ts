import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  createDefaultTemplate,
  getConfigPaths,
  getPresetById,
  loadMcpSandboxConfig,
  saveMcpSandboxConfig,
  toSrtSettingsJson,
} from "../src/config.js";
import { createMcpSandboxPlugin } from "../src/plugin.js";
import type { McpSandboxStatusPayload } from "../src/rpc.js";
import { isWrappedWithSrt, resolveSrtRunner, wrapCommandWithSrt } from "../src/srt.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("config and srt helpers", () => {
  it("loads defaults when mcp-sandbox.json does not exist and persists updates", () => {
    const configDir = makeTempDir("mcp-sandbox-cfg-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: configDir });
    const initial = loadMcpSandboxConfig(paths.configPath);

    assert.deepEqual(initial.servers, {});
    assert.deepEqual(initial.template.network.allowedDomains, []);
    assert.ok(initial.template.filesystem.denyRead.includes("~/.ssh"));

    const preset = getPresetById("networked-npm");
    assert.ok(preset);
    initial.template = preset;
    saveMcpSandboxConfig(paths.configPath, initial);

    const reloaded = loadMcpSandboxConfig(paths.configPath);
    assert.deepEqual(reloaded.template.network.allowedDomains, [
      "registry.npmjs.org",
      "*.npmjs.org",
      "github.com",
      "*.github.com",
    ]);
  });

  it("wraps commands with srt --settings and avoids double-wrapping", () => {
    const profilePath = "/tmp/profiles/fs.json";
    const original = ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"];
    const wrapped = wrapCommandWithSrt(original, ["srt"], profilePath);

    assert.deepEqual(wrapped, [
      "srt",
      "--settings",
      profilePath,
      "--",
      "npx",
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "/workspace",
    ]);
    assert.equal(isWrappedWithSrt(wrapped, profilePath), true);
    assert.deepEqual(wrapCommandWithSrt(wrapped, ["srt"], profilePath), wrapped);
  });

  it("resolves bundled srt runner when srt is not on PATH", () => {
    const runner = resolveSrtRunner(undefined, { PATH: "" });
    assert.equal(runner.available, true);
    assert.equal(runner.source, "bundled");
    assert.equal(runner.command.length, 2);
    assert.ok(runner.command[1]!.endsWith("cli.js"));
  });

  it("serializes SrtProfileConfig to valid srt settings JSON", () => {
    const profile = createDefaultTemplate();
    profile.network.allowedDomains = ["api.github.com"];
    profile.network.allowLocalBinding = true;
    const json = toSrtSettingsJson(profile);

    assert.deepEqual(json.network.allowedDomains, ["api.github.com"]);
    assert.equal(json.network.allowLocalBinding, true);
    assert.deepEqual(json.filesystem.allowWrite, ["/tmp"]);
  });
});

describe("createMcpSandboxPlugin", () => {
  function setupMockContext(initialServers: Record<string, any>) {
    let transformCallback: ((editor: any) => void) | undefined;
    let rpcHandlers: Record<string, (input: unknown, ctx: any) => Promise<any>> = {};
    let reloadCount = 0;
    let emittedEvents: Array<{ name: string; payload: unknown }> = [];

    const runTransform = () => {
      const cloned = structuredClone(initialServers);
      if (!transformCallback) return cloned;
      const editor = {
        list: () => Object.entries(cloned),
        get: (name: string) => cloned[name],
        set: (name: string, cfg: any) => {
          cloned[name] = cfg;
        },
        update: (name: string, fn: (cfg: any) => void) => {
          if (cloned[name]) fn(cloned[name]);
        },
        remove: (name: string) => {
          delete cloned[name];
        },
      };
      transformCallback(editor);
      return cloned;
    };

    const mockCtx: any = {
      location: { directory: "/tmp" },
      mcp: {
        list: async () =>
          Object.keys(initialServers).map((name) => ({
            name,
            status: { status: "connected" },
          })),
        transform: async (cb: (editor: any) => void) => {
          transformCallback = cb;
          runTransform();
          return { dispose: async () => {} };
        },
        reload: async () => {
          reloadCount++;
          runTransform();
        },
      },
      rpc: {
        register: async (_def: any, handlers: any) => {
          rpcHandlers = handlers;
          return {
            dispose: async () => {},
            events: {
              emit: async (name: string, payload: unknown) => {
                emittedEvents.push({ name, payload });
              },
            },
          };
        },
      },
    };

    return {
      mockCtx,
      runTransform,
      getReloadCount: () => reloadCount,
      getHandlers: () => rpcHandlers,
      getEmittedEvents: () => emittedEvents,
    };
  }

  it("distinguishes local vs remote MCP servers, supports one-click all, per-server customization, and templates", async () => {
    const configDir = makeTempDir("mcp-sandbox-plugin-");
    const harness = setupMockContext({
      filesystem: {
        type: "local",
        command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
      },
      git: {
        type: "local",
        command: ["uvx", "mcp-server-git"],
      },
      linear: {
        type: "remote",
        url: "https://mcp.linear.app/sse",
      },
    });

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: true, source: "custom", command: ["srt"] }),
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    // Initially nothing is sandboxed
    const initialStatus = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(initialStatus.localCount, 2);
    assert.equal(initialStatus.remoteCount, 1);
    assert.equal(initialStatus.sandboxedCount, 0);

    const remoteItem = initialStatus.servers.find((s) => s.name === "linear");
    assert.equal(remoteItem?.type, "remote");
    assert.equal(remoteItem?.sandboxable, false);

    // One-click enable all local servers (remote must be skipped)
    const enableAllRes = await handlers.enableAllLocal!({}, {});
    assert.equal(enableAllRes.ok, true);
    assert.equal(enableAllRes.status.sandboxedCount, 2);
    assert.equal(harness.getReloadCount(), 1);

    // Transformed MCP configs: local wrapped, remote untouched
    const transformed = harness.runTransform();
    assert.equal(transformed.filesystem.command[0], "srt");
    assert.equal(transformed.filesystem.command[1], "--settings");
    assert.equal(transformed.filesystem.command[3], "--");
    assert.equal(transformed.filesystem.command[4], "npx");
    assert.equal(transformed.git.command[0], "srt");
    assert.deepEqual(transformed.linear, {
      type: "remote",
      url: "https://mcp.linear.app/sse",
    });

    // Profile JSON file was written on disk
    const fsProfilePath = transformed.filesystem.command[2];
    assert.ok(existsSync(fsProfilePath));
    const fsProfileJson = JSON.parse(readFileSync(fsProfilePath, "utf8"));
    assert.deepEqual(fsProfileJson.filesystem.allowWrite, ["/tmp"]);

    // Remote server cannot be toggled
    const toggleRemoteRes = await handlers.toggleServer!({ name: "linear", enabled: true }, {});
    assert.equal(toggleRemoteRes.ok, false);

    // Individual server customization differs from other servers and template
    const customConfig = createDefaultTemplate();
    customConfig.network.allowedDomains = ["api.github.com"];
    customConfig.filesystem.allowWrite = ["/workspace", "/tmp"];
    await handlers.updateServerConfig!({ name: "git", config: customConfig }, {});

    const afterCustom = harness.runTransform();
    const gitProfileJson = JSON.parse(readFileSync(afterCustom.git.command[2], "utf8"));
    const fsProfileJson2 = JSON.parse(readFileSync(afterCustom.filesystem.command[2], "utf8"));
    assert.deepEqual(gitProfileJson.network.allowedDomains, ["api.github.com"]);
    assert.deepEqual(fsProfileJson2.network.allowedDomains, []);

    // Update template and apply to one server ("filesystem") without overwriting "git"
    const newTemplate = createDefaultTemplate();
    newTemplate.network.allowedDomains = ["registry.npmjs.org"];
    await handlers.updateTemplate!({ template: newTemplate }, {});
    await handlers.applyTemplateToServer!({ name: "filesystem" }, {});

    const afterTemplateOne = harness.runTransform();
    const fsProfileJson3 = JSON.parse(readFileSync(afterTemplateOne.filesystem.command[2], "utf8"));
    const gitProfileJson2 = JSON.parse(readFileSync(afterTemplateOne.git.command[2], "utf8"));
    assert.deepEqual(fsProfileJson3.network.allowedDomains, ["registry.npmjs.org"]);
    assert.deepEqual(gitProfileJson2.network.allowedDomains, ["api.github.com"]);

    // Disable all local servers
    const disableAllRes = await handlers.disableAllLocal!({}, {});
    assert.equal(disableAllRes.status.sandboxedCount, 0);
    const afterDisable = harness.runTransform();
    assert.deepEqual(afterDisable.filesystem.command, [
      "npx",
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "/workspace",
    ]);

    if (typeof cleanup === "function") await cleanup();
  });
});
