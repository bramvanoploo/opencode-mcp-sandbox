# Agent Guidelines — `opencode-mcp-sandbox`

This repository is part of the **OpenCode Security Suite**, alongside two companion plugins:
- `opencode-sandbox` (built-in file, terminal, and network sandbox)
- `opencode-mcp-sandbox` (this repo — local & remote MCP server isolation and blocking)
- `opencode-leak-guard` (egress, redirect, secret-scanning, and `opencode.json` hardening)

All three plugins MUST maintain the same visual language, page structure, and beginner-friendly UX in `src/gui.tsx`.

---

## Settings UI Rules (`src/gui.tsx`)

### 1. Audience & Copy
- **Write for non-technical users.** Assume users do not know terms like `srt`, `PTY`, `Unix sockets`, `HTTP/SSE`, or `fail-closed`.
- Every card and every setting row MUST have a plain-English title and a clear 1-sentence description.
- Use `<InfoTip>` (`ctx.ui.Icon name="info"` + `ctx.ui.Tooltip`) **sparingly** — only where extra context or an example genuinely helps. Never add tooltips to obvious toggles like "Show prompt bubble".
- Keep technical options (local binding, Unix sockets, macOS PTY, weaker nested sandbox) tucked inside a collapsible `Advanced system options` drawer.

### 2. Mandatory Page Section Order
Keep `SettingsPage` in this exact top-to-bottom order (gap `14px`, padding `12px 0`):
1. **Status Hero (`SettingsCard`)**: `mcp` icon, title `MCP Sandbox`, live `StatusBadge` (`dot: true`), plain subtitle, `Refresh` button, error/unavailable `CalloutBanner`s, 3-pill `StatPill` strip (`Local servers`, `Remote servers`, `Blocked overall`), and divided `Emergency access control` (`Block all servers` / `Unblock all`).
2. **Default Sandbox Rules (`SettingsCard`)**: Preset cards (`Strict (Recommended)`, `Workspace`, `Developer (npm & GitHub)`) always visible with plain summaries, `Apply to all local` button right in this card's header, and collapsible `ProfileEditor`.
3. **Local MCP Servers (`SettingsCard`)**: Bulk `Sandbox all` / `Unsandbox all` in the card header + uniform local server rows.
4. **Remote MCP Servers (`SettingsCard`)**: Always visible (never hidden in a collapsed card). Bulk `Block all remote` / `Unblock all remote` in the card header, `Block new remote servers automatically` switch right below (Global tab only — project tabs have no per-project default switch), and uniform remote server rows.
5. **Display & Controls (`SettingsCard`)**: `Show prompt bubble` (`id="show-bubble"`), `Show header status icon` (`id="show-header-button"`), and `Open mcp-sandbox.json`.
6. **OpenCode Security Suite (`SettingsCard`)**: Companion status cards, `Check Updates`, `Update All`, `Install Both` — must match `opencode-sandbox` and `opencode-leak-guard`.
7. **Links (`ctx.ui.SettingsSection title="Links"`)**: GitHub, Issues, npm.

### 3. Local vs Remote Server Parity
- Local and remote server rows MUST share the same card container (`ITEM_CARD_STYLE`), title + live dotted `StatusBadge`, monospace command/URL subtitle, right-aligned mode `SegmentedControl`, and `UninstallButton` (trash `IconButton` with tooltip and inline `Remove` / `Cancel` confirm).
- Local mode selector: `Sandboxed` (safe) | `No sandbox` (caution) | `Blocked` (open), followed by `Rules`, `Logs`, and `UninstallButton`.
- Remote mode selector: `Allowed` (caution) | `Blocked` (open), followed by `UninstallButton`.
- Inside a local server's expanded `Rules` panel, label the save button **`Save rules`** (never "Apply template") and keep **`Reset to defaults`** wired to `applyTemplateToServer`.

### 4. Shared Design Tokens & Components (Do Not Drift)
- Colors (`PALETTE`):
  - `safe`: `#3f8f5b` (`63, 143, 91`)
  - `caution`: `#c28a2b` (`194, 138, 43`)
  - `danger`: `#d0605e` (`185, 74, 72`)
  - `info`: `#8a99ad` (`130, 145, 165`)
- Outer cards: `border: 1px solid var(--border-weak-base)`, `border-radius: 10px`, `padding: 16px`, `gap: 12px`.
- Nested item cards: `padding: 12px`, `border-radius: 8px`, `border: 1px solid var(--border-weak-base)`, `background: var(--surface-base)`.
- Lists of domains, paths, or sockets MUST use `RuleListEditor` (never raw comma-separated inputs).
- Use `ctx.appearance?.font("mono") ?? "monospace"` for paths, commands, URLs, and logs.
- Use `ctx.ui.TextInput` instead of raw HTML `<input>` elements.

### 5. Backend & Functional Invariants
- Never remove existing RPC methods, `SettingsPage.entries` IDs, `ComposerPill`, `TitlebarItem`, or `Command` registrations.
- In `src/plugin.ts`, server rule mutations (`toggleServer`, `enableAllLocal`, `applyTemplateToServer`, `applyTemplateToAll`, `updateServerConfig`) MUST preserve any existing boolean `blocked` flag on `cfg.servers[name]`.
- For deeper cross-plugin UI reference and the parity checklist, read `.agents/skills/opencode-security-suite-ui/SKILL.md`.

## Verification
Before finishing any change, always run:
```bash
npm run all
```
All type checks (`tsc --noEmit`), builds (`dist/gui-experimental.cjs`), and tests MUST pass.
