import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  cloneProfile,
  createDefaultTemplate,
  getConfigPaths,
  getPresetById,
  loadMcpSandboxConfig,
  normalizeProfile,
  profilesEqual,
  saveMcpSandboxConfig,
  stripJsonComments,
  toSrtSettingsJson,
  type PresetId,
} from "../src/config.js";
import { createMcpSandboxPlugin } from "../src/plugin.js";
import {
  formatListInput,
  formatRpcError,
  isRecord,
  parseActionResult,
  parseListInput,
  type McpSandboxStatusPayload,
} from "../src/rpc.js";
import {
  isWrappedWithSrt,
  resolveSrtRunner,
  sanitizeServerFileName,
  wrapCommandWithSrt,
  writeServerProfileFile,
} from "../src/srt.js";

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

describe("config helpers", () => {
  it("resolves config paths from OPENCODE_CONFIG_DIR, XDG_CONFIG_HOME, or default", () => {
    const custom = getConfigPaths({ OPENCODE_CONFIG_DIR: "/tmp/custom-oc" });
    assert.equal(custom.configDir, "/tmp/custom-oc");
    assert.equal(custom.configPath, "/tmp/custom-oc/mcp-sandbox.json");
    assert.equal(custom.profilesDir, "/tmp/custom-oc/mcp-sandbox/profiles");

    const xdg = getConfigPaths({ XDG_CONFIG_HOME: "/tmp/xdg-cfg" });
    assert.equal(xdg.configDir, "/tmp/xdg-cfg/opencode");

    const fallback = getConfigPaths({});
    assert.ok(fallback.configPath.endsWith("mcp-sandbox.json"));
  });

  it("strips JSONC comments while preserving strings and escapes", () => {
    const jsonc = `{
      // line comment
      "url": "https://example.com//not-a-comment",
      "quote": "escaped \\" // still in string",
      /* block
         comment */
      "ok": true
    }`;
    const parsed = JSON.parse(stripJsonComments(jsonc));
    assert.equal(parsed.url, "https://example.com//not-a-comment");
    assert.equal(parsed.quote, 'escaped " // still in string');
    assert.equal(parsed.ok, true);
  });

  it("loads defaults for missing, malformed, or non-object config files", () => {
    const dir = makeTempDir("mcp-sandbox-badcfg-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });

    // Missing file
    assert.deepEqual(loadMcpSandboxConfig(paths.configPath).servers, {});

    // Malformed JSON
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configPath, "{ invalid json", "utf8");
    assert.deepEqual(loadMcpSandboxConfig(paths.configPath).servers, {});

    // Non-object JSON
    writeFileSync(paths.configPath, "[]", "utf8");
    assert.deepEqual(loadMcpSandboxConfig(paths.configPath).servers, {});

    // Partial/valid JSONC with invalid server entry and srtCommand
    writeFileSync(
      paths.configPath,
      `{
        // custom srtCommand
        "srtCommand": ["srt", ""],
        "template": {
          "network": { "allowedDomains": [" example.com ", "example.com"], "allowLocalBinding": true },
          "filesystem": { "allowRead": ["."], "denyRead": [], "allowWrite": ["/tmp"], "denyWrite": [] },
          "allowPty": true,
          "enableWeakerNestedSandbox": true
        },
        "servers": {
          "bad": "not-an-object",
          "good": { "enabled": true, "config": { "network": { "allowedDomains": ["a.com"] } } }
        }
      }`,
      "utf8",
    );
    const loaded = loadMcpSandboxConfig(paths.configPath);
    assert.deepEqual(loaded.srtCommand, ["srt"]);
    assert.deepEqual(loaded.template.network.allowedDomains, ["example.com"]);
    assert.equal(loaded.template.allowPty, true);
    assert.equal(loaded.template.enableWeakerNestedSandbox, true);
    assert.equal(loaded.servers.bad, undefined);
    assert.equal(loaded.servers.good?.enabled, true);
    assert.deepEqual(loaded.servers.good?.config.network.allowedDomains, ["a.com"]);
  });

  it("handles presets, normalizeProfile, cloneProfile, and toSrtSettingsJson", () => {
    assert.equal(getPresetById("nonexistent" as PresetId), undefined);
    const strict = getPresetById("strict");
    const workspace = getPresetById("workspace");
    const npmPreset = getPresetById("networked-npm");
    assert.ok(strict && workspace && npmPreset);

    const normalizedFromBad = normalizeProfile("not-an-object", strict);
    assert.deepEqual(normalizedFromBad, strict);

    const cloned = cloneProfile(strict);
    assert.equal(profilesEqual(strict, cloned), true);
    cloned.network.allowUnixSockets = ["/tmp/sock.sock"];
    assert.equal(profilesEqual(strict, cloned), false);
    cloned.network.allowAllUnixSockets = true;
    cloned.allowPty = true;
    cloned.enableWeakerNestedSandbox = true;

    const json = toSrtSettingsJson(cloned, ["/extra/read", "."]);
    assert.equal(json.network.allowAllUnixSockets, true);
    assert.deepEqual(json.network.allowUnixSockets, ["/tmp/sock.sock"]);
    assert.equal(json.allowPty, true);
    assert.equal(json.enableWeakerNestedSandbox, true);
    assert.ok(json.filesystem.allowRead.includes("/extra/read"));
    assert.equal(json.filesystem.allowRead.filter((p) => p === ".").length, 1);

    // Save and reload roundtrip
    const dir = makeTempDir("mcp-sandbox-roundtrip-");
    const paths = getConfigPaths({ OPENCODE_CONFIG_DIR: dir });
    saveMcpSandboxConfig(paths.configPath, { template: npmPreset, servers: {} });
    assert.deepEqual(
      loadMcpSandboxConfig(paths.configPath).template.network.allowedDomains,
      npmPreset.network.allowedDomains,
    );
  });
});

describe("srt helpers", () => {
  it("resolves custom, bundled (with and without node on PATH), and PATH srt runners", () => {
    const custom = resolveSrtRunner(["/custom/srt", "--flag"]);
    assert.equal(custom.available, true);
    assert.equal(custom.source, "custom");
    assert.deepEqual(custom.command, ["/custom/srt", "--flag"]);

    // Bundled with node on PATH
    const binDir = makeTempDir("mcp-sandbox-bin-");
    const nodeBin = join(binDir, "node");
    writeFileSync(nodeBin, "#!/bin/sh\n", "utf8");
    chmodSync(nodeBin, 0o755);
    const bundledWithNode = resolveSrtRunner(undefined, { PATH: binDir });
    assert.equal(bundledWithNode.available, true);
    assert.equal(bundledWithNode.source, "bundled");
    assert.equal(bundledWithNode.command[0], nodeBin);
    assert.ok(bundledWithNode.command[1]!.endsWith("cli.js"));

    // Bundled without node on PATH falls back to "node"
    const bundledNoPath = resolveSrtRunner(undefined, { PATH: "" });
    assert.equal(bundledNoPath.available, true);
    assert.equal(bundledNoPath.source, "bundled");
    assert.equal(bundledNoPath.command[0], "node");
  });

  it("sanitizes server filenames without collisions and writes profile files", () => {
    const a = sanitizeServerFileName("foo/bar");
    const b = sanitizeServerFileName("foo_bar");
    assert.notEqual(a, b);
    assert.ok(sanitizeServerFileName("///").startsWith("mcp-"));

    const profilesDir = makeTempDir("mcp-sandbox-profiles-");
    const profile = createDefaultTemplate();
    const fileWithDeny = writeServerProfileFile(profilesDir, "My Server", profile);
    assert.ok(existsSync(fileWithDeny));
    const parsed = JSON.parse(readFileSync(fileWithDeny, "utf8"));
    assert.ok(Array.isArray(parsed.filesystem.allowRead));

    profile.filesystem.denyRead = [];
    const fileNoDeny = writeServerProfileFile(profilesDir, "NoDeny", profile);
    assert.ok(existsSync(fileNoDeny));
  });

  it("wraps commands safely and ignores empty commands or runners", () => {
    const profilePath = "/tmp/profiles/fs.json";
    assert.deepEqual(wrapCommandWithSrt([], ["srt"], profilePath), []);
    assert.deepEqual(wrapCommandWithSrt(["npx"], [], profilePath), ["npx"]);

    const original = ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"];
    const wrapped = wrapCommandWithSrt(original, ["srt"], profilePath);
    assert.equal(isWrappedWithSrt(wrapped, profilePath), true);
    assert.equal(isWrappedWithSrt(original, profilePath), false);
    assert.deepEqual(wrapCommandWithSrt(wrapped, ["srt"], profilePath), wrapped);
  });
});

describe("rpc helpers", () => {
  it("parses records, errors, list inputs, and action results", () => {
    assert.equal(isRecord({ a: 1 }), true);
    assert.equal(isRecord(null), false);
    assert.equal(isRecord([]), false);

    assert.equal(formatRpcError(new Error("boom")), "boom");
    assert.equal(formatRpcError("oops"), "oops");
    assert.equal(formatRpcError(42), "42");

    assert.deepEqual(parseListInput("a.com, b.com\na.com\n  c.com  "), ["a.com", "b.com", "c.com"]);
    assert.equal(formatListInput(["a.com", "b.com"]), "a.com, b.com");

    assert.deepEqual(parseActionResult("bad"), { ok: false, message: "Invalid RPC response" });
    assert.deepEqual(parseActionResult({ ok: true, message: "done", status: { localCount: 1 } }), {
      ok: true,
      message: "done",
      status: { localCount: 1 },
    });
    assert.deepEqual(parseActionResult({ ok: false }), {
      ok: false,
      message: "",
      status: undefined,
    });
  });
});

describe("createMcpSandboxPlugin", () => {
  function setupMockContext(
    initialServers: Record<string, any>,
    options: { listThrows?: boolean; emitThrows?: boolean } = {},
  ) {
    let transformCallback: ((editor: any) => void) | undefined;
    let rpcHandlers: Record<string, (input: unknown, ctx: any) => Promise<any>> = {};
    let reloadCount = 0;
    const emittedEvents: Array<{ name: string; payload: unknown }> = [];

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
        list: async () => {
          if (options.listThrows) throw new Error("mcp list failed");
          return Object.keys(initialServers).map((name) => ({
            name,
            status: name === "disabledLocal" ? { status: "failed", error: "disabled" } : { status: "connected" },
          }));
        },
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
                if (options.emitThrows) throw new Error("emit failed");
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

  it("distinguishes local vs remote MCP servers, supports bulk, template, preset, and per-server actions", async () => {
    const configDir = makeTempDir("mcp-sandbox-plugin-");
    const harness = setupMockContext({
      filesystem: {
        type: "local",
        command: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
        cwd: "/workspace",
      },
      git: {
        type: "local",
        command: ["uvx", "mcp-server-git"],
      },
      disabledLocal: {
        type: "local",
        command: ["node", "disabled.js"],
        disabled: true,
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

    const initialStatus = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(initialStatus.localCount, 3);
    assert.equal(initialStatus.remoteCount, 1);
    assert.equal(initialStatus.sandboxedCount, 0);

    // One-click enable all local servers (remote must be skipped)
    const enableAllRes = await handlers.enableAllLocal!({}, {});
    assert.equal(enableAllRes.ok, true);
    assert.equal(enableAllRes.status.sandboxedCount, 3);
    assert.equal(harness.getReloadCount(), 1);

    // Transformed MCP configs: enabled local wrapped, disabledLocal untouched, remote untouched
    const transformed = harness.runTransform();
    assert.equal(transformed.filesystem.command[0], "srt");
    assert.equal(transformed.git.command[0], "srt");
    assert.deepEqual(transformed.disabledLocal.command, ["node", "disabled.js"]);
    assert.deepEqual(transformed.linear, {
      type: "remote",
      url: "https://mcp.linear.app/sse",
    });

    // Toggle individual server off & back on
    const toggleOff = await handlers.toggleServer!({ name: "git", enabled: false }, {});
    assert.equal(toggleOff.ok, true);
    assert.equal(toggleOff.status.sandboxedCount, 2);
    const toggleOn = await handlers.toggleServer!({ name: "git" }, {});
    assert.equal(toggleOn.ok, true);
    assert.equal(toggleOn.status.sandboxedCount, 3);

    // Validation errors for missing/remote names
    assert.equal((await handlers.toggleServer!({}, {})).ok, false);
    assert.equal((await handlers.toggleServer!({ name: "linear", enabled: true }, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({}, {})).ok, false);
    assert.equal((await handlers.applyTemplateToServer!({ name: "linear" }, {})).ok, false);
    assert.equal((await handlers.updateServerConfig!({}, {})).ok, false);
    assert.equal((await handlers.updateServerConfig!({ name: "linear", config: {} }, {})).ok, false);

    // Individual server customization differs from other servers and template
    const customConfig = createDefaultTemplate();
    customConfig.network.allowedDomains = ["api.github.com"];
    customConfig.filesystem.allowWrite = ["/workspace", "/tmp"];
    await handlers.updateServerConfig!({ name: "git", config: customConfig }, {});

    const afterCustom = harness.runTransform();
    const gitProfileJson = JSON.parse(readFileSync(afterCustom.git.command[2], "utf8"));
    const fsProfileJson = JSON.parse(readFileSync(afterCustom.filesystem.command[2], "utf8"));
    assert.deepEqual(gitProfileJson.network.allowedDomains, ["api.github.com"]);
    assert.deepEqual(fsProfileJson.network.allowedDomains, []);

    // Apply preset to template and apply template to one server
    const badPreset = await handlers.applyPresetToTemplate!({ presetId: "invalid" }, {});
    assert.equal(badPreset.ok, false);
    const goodPreset = await handlers.applyPresetToTemplate!({ presetId: "networked-npm" }, {});
    assert.equal(goodPreset.ok, true);

    await handlers.applyTemplateToServer!({ name: "filesystem" }, {});
    const afterTemplateOne = harness.runTransform();
    const fsProfileJson2 = JSON.parse(readFileSync(afterTemplateOne.filesystem.command[2], "utf8"));
    assert.ok(fsProfileJson2.network.allowedDomains.includes("registry.npmjs.org"));

    // Update template and apply to all local servers
    const newTemplate = createDefaultTemplate();
    newTemplate.network.allowedDomains = ["example.org"];
    await handlers.updateTemplate!({ template: newTemplate }, {});
    const applyAllRes = await handlers.applyTemplateToAll!({ enable: true }, {});
    assert.equal(applyAllRes.ok, true);

    const afterApplyAll = harness.runTransform();
    const gitProfileJson2 = JSON.parse(readFileSync(afterApplyAll.git.command[2], "utf8"));
    assert.deepEqual(gitProfileJson2.network.allowedDomains, ["example.org"]);

    // Reload MCPs explicitly
    const reloadRes = await handlers.reloadMcps!({}, {});
    assert.equal(reloadRes.ok, true);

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

  it("handles unavailable srt runner and mcp.list / event emit errors gracefully", async () => {
    const configDir = makeTempDir("mcp-sandbox-unavail-");
    const harness = setupMockContext(
      {
        filesystem: { type: "local", command: ["npx", "fs"] },
      },
      { listThrows: true, emitThrows: true },
    );

    const plugin = createMcpSandboxPlugin({
      env: { OPENCODE_CONFIG_DIR: configDir, PATH: "" },
      resolveRunner: () => ({ available: false, source: "unavailable", command: [] }),
    });

    const cleanup = await plugin.setup(harness.mockCtx);
    const handlers = harness.getHandlers();

    const status = (await handlers.status!({}, {})) as McpSandboxStatusPayload;
    assert.equal(status.srtAvailable, false);
    assert.equal(status.servers[0]?.runtimeStatus, "unknown");

    const enableAll = await handlers.enableAllLocal!({}, {});
    assert.equal(enableAll.ok, false);

    // Even if server config has enabled: true, transform does not wrap when runner is unavailable
    await handlers.toggleServer!({ name: "filesystem", enabled: true }, {});
    const transformed = harness.runTransform();
    assert.deepEqual(transformed.filesystem.command, ["npx", "fs"]);

    if (typeof cleanup === "function") await cleanup();
  });
});
