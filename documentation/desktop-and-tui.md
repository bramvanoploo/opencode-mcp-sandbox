# Desktop UI & TUI Commands

## OpenCode Desktop

### Prompt Bubble & Header Toggle Button

- **Prompt Bubble** (above the composer input, enabled by default when at least one MCP server is configured):
  - Displays the current MCP sandbox state (`MCP Sandbox (x/y)`, `MCP Sandbox off`, `MCP Sandbox`, or `MCP Sandbox unavailable`), with tooltip counts for both local sandboxed and remote blocked servers.
  - Lists **local MCP servers** (toggle `srt` sandbox on/off) and **remote MCP servers** (block/unblock) with one click.
  - Includes bulk **Sandbox all local servers** / **Unsandbox all local servers** actions (when multiple local servers are configured) and a shortcut to **MCP Sandbox settings...**.
- **Header Toggle Button** (in the window titlebar, enabled by default when at least one MCP server is configured):
  - Shows `MCP <protected>/<total>` (counting sandboxed/blocked local servers and blocked remote servers) with green (all protected), amber (partially protected), or red (off / unavailable) styling.
  - Clicking it toggles protection across configured local and remote MCP servers (or opens settings if the sandbox runtime is unavailable for local servers).
- Both controls are automatically hidden when no MCP servers are configured, and can be shown or hidden from **Settings → MCP Sandbox → Display & Controls** using the **Show prompt bubble** and **Show header toggle button** switches.

### Settings Page (`Settings → MCP Sandbox`)

1. **Status Hero**:
   - Live status badge (`Protected`, `Partially protected`, `Unprotected`, `All blocked`, `No servers`, or `Sandbox unavailable`), **Refresh** button, and any configuration or runtime banners.
   - 3-pill summary strip (**Local servers**, **Remote servers**, **Blocked overall**).
   - **Emergency access control**: **Block all servers** / **Unblock all** buttons.
2. **Local MCP Servers**:
   - Bulk **Sandbox all** / **Unsandbox all** buttons in the card header.
   - Uniform server cards with live status badge, command + runtime status subtitle, a 3-way mode selector (**Sandboxed** | **No sandbox** | **Blocked**) next to the **Uninstall** button on the right, and **Rules** / **Logs** buttons aligned below the server path:
     - **Rules**: Inline per-server editor with **Preview JSON**, **Reset to defaults**, and **Save rules**.
     - **Logs**: Expandable, scrollable per-server log viewer with keyword search, **All / Allowed / Blocked** filters, **Refresh**, and **Clear log**.
     - **Uninstall**: Removes the server from `opencode.json` / `opencode.jsonc` (with inline **Remove / Cancel** confirmation) and cleans up its profile and logs.
3. **Remote MCP Servers**:
   - Always visible below Local MCP Servers, with bulk **Block all remote** / **Unblock all remote** buttons and a **Block new remote servers automatically** switch.
   - Uniform server cards with live status badge, URL + runtime status subtitle, a 2-way mode selector (**Allowed** | **Blocked**), and **Uninstall**.
4. **Default Sandbox Rules**:
   - Quick preset cards (**Strict (Recommended)**, **Workspace**, **Developer (npm & GitHub)**), **Apply to all local** button in the header, and an expandable rules editor (**Customize rules**) with **Advanced system options** tucked inside a collapsible drawer.
5. **Display & Controls**:
   - **Show prompt bubble** and **Show header toggle button** switches (both on by default, and toggled off/disabled when no MCP servers are configured).
   - **Open mcp-sandbox.json** button (auto-creates `mcp-sandbox.json` with defaults if it does not exist yet).
6. **OpenCode Security Suite**:
   - Companion status cards for `@bramvanoploo/opencode-sandbox` and `@bramvanoploo/opencode-leak-guard`, with **Check Updates**, **Update All**, **Install Both**, and per-plugin **Install** / **Update** actions.
7. **Links**:
   - Quick links to the GitHub repository, issue tracker, and npm package.

### Desktop Command Palette

- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`
- `MCP Sandbox: Block all MCP servers`
- `MCP Sandbox: Unblock all MCP servers`

## OpenCode TUI

Open the Command Palette (`Ctrl+P` or `/`) and search for **MCP Sandbox**:

- `MCP Sandbox: Manage servers` — interactive dialog to run bulk actions (sandbox/unsandbox local, apply template, block/unblock all or all remote), edit the default template, or manage individual servers:
  - Toggle `srt` sandbox on/off (local servers)
  - Block / Unblock MCP server
  - Uninstall MCP server
  - Apply default template
  - Customize sandbox config fields interactively
  - View generated `srt` settings JSON
  - **View sandbox logs (allowed / blocked)**
  - **Clear sandbox logs**
- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`
- `MCP Sandbox: Block all MCP servers`
- `MCP Sandbox: Unblock all MCP servers`
- `MCP Sandbox: Edit default template`
- `MCP Sandbox: Show status` — displays runtime info, server sandbox states, and any `Config error`
- `MCP Sandbox: Check & update security plugins` — checks npm for updates and lets you update `@bramvanoploo/opencode-mcp-sandbox` and installed companion plugins
