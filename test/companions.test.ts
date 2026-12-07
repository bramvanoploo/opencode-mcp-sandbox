import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COMPANION_PLUGINS,
  detectCompanionPlugins,
  installCompanionPlugins,
  matchesCompanionSpec,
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
