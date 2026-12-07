import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COMPANION_PLUGINS,
  compareSemver,
  createPluginUpdateTracker,
  detectCompanionPlugins,
  installCompanionPlugins,
  isNewerVersion,
  matchesCompanionSpec,
  resolveInstalledPluginVersion,
  TRIAD_PLUGINS,
  UPDATE_CHECK_INTERVAL_MS,
} from "../src/companions.js";

test("matchesCompanionSpec recognizes npm, versioned, and local path specs", () => {
  const sbDef = COMPANION_PLUGINS[0]!;
  assert.equal(matchesCompanionSpec("@bramvanoploo/opencode-sandbox", sbDef), true);
  assert.equal(matchesCompanionSpec("@bramvanoploo/opencode-sandbox@0.8.0", sbDef), true);
  assert.equal(matchesCompanionSpec("/home/user/Projects/opencode-sandbox", sbDef), true);
  assert.equal(matchesCompanionSpec("/home/user/Projects/opencode-mcp-sandbox", sbDef), false);
});

test("detectCompanionPlugins detects missing, active, failed, and pendingRestart states", () => {
  const root = mkdtempSync(join(tmpdir(), "mcp-comp-"));
  const globalPath = join(root, "opencode.json");
  const projectPath = join(root, "project-opencode.json");

  try {
    writeFileSync(
      globalPath,
      `{\n  // JSONC with trailing comma\n  "plugins": ["@bramvanoploo/opencode-leak-guard@latest",],\n}\n`,
      "utf8",
    );
    writeFileSync(
      projectPath,
      JSON.stringify({ plugin: ["/workspace/opencode-sandbox"] }),
      "utf8",
    );

    const status = detectCompanionPlugins(
      [
        {
          id: "opencode-sandbox",
          source: { type: "local", path: "/workspace/opencode-sandbox" },
          state: { status: "active" },
        },
      ],
      [globalPath, projectPath],
    );

    const sb = status.find((c) => c.id === "opencode-sandbox")!;
    const lg = status.find((c) => c.id === "opencode-leak-guard")!;
    assert.equal(sb.installed, true);
    assert.equal(sb.active, true);
    assert.equal(sb.pendingRestart, false);

    assert.equal(lg.installed, true);
    assert.equal(lg.active, false);
    assert.equal(lg.pendingRestart, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installCompanionPlugins installs missing plugins and handles ENOENT", async () => {
  const initial = detectCompanionPlugins([], []);
  const installedCalls: string[] = [];

  const resAll = await installCompanionPlugins("all", initial, async (pkg) => {
    installedCalls.push(pkg);
  });
  assert.equal(resAll.ok, true);
  assert.deepEqual(installedCalls, [
    "@bramvanoploo/opencode-sandbox",
    "@bramvanoploo/opencode-leak-guard",
  ]);

  const enoent = await installCompanionPlugins("opencode-leak-guard", initial, async () => {
    const err = new Error("spawn opencode ENOENT") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  });
  assert.equal(enoent.ok, false);
  assert.match(enoent.message, /opencode plugin add @bramvanoploo\/opencode-leak-guard/);
});

test("compareSemver and isNewerVersion handle standard and prerelease versions", () => {
  assert.equal(compareSemver("v1.2.3", "1.2.3"), 0);
  assert.equal(compareSemver("1.2.4", "1.2.3"), 1);
  assert.equal(compareSemver("1.2.3", "1.3.0"), -1);
  assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(compareSemver("1.0.0-rc.10", "1.0.0-rc.2"), 1);
  assert.equal(compareSemver("1.0.0-alpha-2", "1.0.0-alpha-1"), 1);
  assert.equal(isNewerVersion("0.8.0", "0.7.1"), true);
  assert.equal(isNewerVersion("0.7.1", "0.7.1"), false);
  assert.equal(isNewerVersion("", "0.7.1"), false);
});

test("resolveInstalledPluginVersion reads self, local checkout, and node_modules cache", () => {
  const root = mkdtempSync(join(tmpdir(), "mcp-ver-"));
  const localDir = join(root, "local-sandbox");
  const cacheRoot = join(root, "cache");
  const leakGuardPkgDir = join(cacheRoot, "opencode", "node_modules", "@bramvanoploo", "opencode-leak-guard");
  const customConfigDir = join(root, "custom-opencode-dir");
  const customConfigPkgDir = join(customConfigDir, "node_modules", "@bramvanoploo", "opencode-leak-guard");

  try {
    mkdirSync(localDir, { recursive: true });
    writeFileSync(join(localDir, "package.json"), JSON.stringify({ version: "0.9.0" }), "utf8");
    mkdirSync(leakGuardPkgDir, { recursive: true });
    writeFileSync(join(leakGuardPkgDir, "package.json"), JSON.stringify({ version: "0.4.2" }), "utf8");
    mkdirSync(customConfigPkgDir, { recursive: true });
    writeFileSync(join(customConfigPkgDir, "package.json"), JSON.stringify({ version: "0.4.5" }), "utf8");

    const loaded = [
      { id: "opencode-sandbox", source: { type: "local", path: localDir } },
    ];

    const selfDef = TRIAD_PLUGINS.find((p) => p.id === "opencode-mcp-sandbox")!;
    const sbDef = TRIAD_PLUGINS.find((p) => p.id === "opencode-sandbox")!;
    const lgDef = TRIAD_PLUGINS.find((p) => p.id === "opencode-leak-guard")!;

    assert.equal(
      resolveInstalledPluginVersion(selfDef, loaded, "opencode-mcp-sandbox", "0.7.1", { XDG_CACHE_HOME: cacheRoot }),
      "0.7.1",
    );
    assert.equal(
      resolveInstalledPluginVersion(sbDef, loaded, "opencode-mcp-sandbox", "0.7.1", { XDG_CACHE_HOME: cacheRoot }),
      "0.9.0",
    );
    assert.equal(
      resolveInstalledPluginVersion(lgDef, loaded, "opencode-mcp-sandbox", "0.7.1", { XDG_CACHE_HOME: cacheRoot }),
      "0.4.2",
    );
    assert.equal(
      resolveInstalledPluginVersion(lgDef, loaded, "opencode-mcp-sandbox", "0.7.1", {
        XDG_CACHE_HOME: join(root, "empty-cache"),
        OPENCODE_CONFIG_DIR: customConfigDir,
      }),
      "0.4.5",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createPluginUpdateTracker caches checks, enriches companions, and updates targets", async () => {
  const root = mkdtempSync(join(tmpdir(), "mcp-upd-"));
  const cacheRoot = join(root, "cache");
  const sbPkgDir = join(cacheRoot, "opencode", "node_modules", "@bramvanoploo", "opencode-sandbox");
  mkdirSync(sbPkgDir, { recursive: true });
  writeFileSync(join(sbPkgDir, "package.json"), JSON.stringify({ version: "0.8.0" }), "utf8");

  try {
    let clock = 1_000_000;
    let fetchCount = 0;
    const updatedPkgs: string[] = [];

    const tracker = createPluginUpdateTracker("opencode-mcp-sandbox", {
      selfVersion: "0.7.1",
      env: { XDG_CACHE_HOME: cacheRoot },
      now: () => clock,
      fetchLatestVersion: async (pkg) => {
        fetchCount += 1;
        if (pkg === "@bramvanoploo/opencode-mcp-sandbox") return "0.7.2";
        if (pkg === "@bramvanoploo/opencode-sandbox") return "0.8.1";
        return "0.5.0";
      },
      updatePlugin: async (pkg) => {
        updatedPkgs.push(pkg);
      },
    });

    const loaded = [{ id: "opencode-sandbox", source: { type: "package", target: "@bramvanoploo/opencode-sandbox" } }];
    await tracker.checkAll(loaded);
    assert.equal(fetchCount, 2); // self + installed opencode-sandbox (leak-guard not installed)

    // Within TTL, checkAll without forceRefresh uses cache
    clock += 1000;
    await tracker.checkAll(loaded);
    assert.equal(fetchCount, 2);

    // forceRefresh bypasses TTL
    await tracker.checkAll(loaded, true);
    assert.equal(fetchCount, 4);

    // Past TTL triggers refresh
    clock += UPDATE_CHECK_INTERVAL_MS + 1;
    await tracker.checkAll(loaded);
    assert.equal(fetchCount, 6);

    const selfStatus = tracker.getSelfStatus(loaded);
    assert.equal(selfStatus.installedVersion, "0.7.1");
    assert.equal(selfStatus.latestVersion, "0.7.2");
    assert.equal(selfStatus.updateAvailable, true);

    const companions = detectCompanionPlugins(loaded, []);
    const enriched = tracker.enrichCompanions(companions, loaded);
    const sb = enriched.find((c) => c.id === "opencode-sandbox")!;
    const lg = enriched.find((c) => c.id === "opencode-leak-guard")!;
    assert.equal(sb.updateAvailable, true);
    assert.equal(sb.latestVersion, "0.8.1");
    assert.equal(lg.updateAvailable, false);

    // Update all outdated targets
    const resAll = await tracker.updateTarget("all", loaded);
    assert.equal(resAll.ok, true);
    assert.deepEqual(updatedPkgs, [
      "@bramvanoploo/opencode-sandbox",
      "@bramvanoploo/opencode-mcp-sandbox",
    ]);
    assert.equal(tracker.getSelfStatus(loaded).updateAvailable, false);

    // Offline fetch failure does not lock out background checks for 6 hours
    let offlineCalls = 0;
    const offlineTracker = createPluginUpdateTracker("opencode-mcp-sandbox", {
      selfVersion: "0.7.1",
      now: () => clock,
      fetchLatestVersion: async () => {
        offlineCalls += 1;
        return undefined;
      },
    });
    await offlineTracker.checkAll([]);
    await offlineTracker.checkAll([]);
    assert.equal(offlineCalls, 2);

    // ENOENT handling on updatePlugin
    const enoentTracker = createPluginUpdateTracker("opencode-mcp-sandbox", {
      selfVersion: "0.7.1",
      updatePlugin: async () => {
        const err = new Error("spawn opencode ENOENT") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
    });
    const enoentRes = await enoentTracker.updateTarget("opencode-mcp-sandbox", []);
    assert.equal(enoentRes.ok, false);
    assert.match(enoentRes.message, /opencode plugin update @bramvanoploo\/opencode-mcp-sandbox/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
