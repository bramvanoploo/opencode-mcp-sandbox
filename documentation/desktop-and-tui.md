# Desktop UI & TUI Commands

## OpenCode Desktop

### Prompt Bubble & Header Toggle Button

- **Prompt Bubble** (above the composer input, enabled by default):
  - Displays the current local MCP sandbox state (`MCP Sandbox (x/y)`, `MCP Sandbox off`, `MCP Sandbox`, or `MCP Sandbox unavailable`).
  - Lists **only toggleable local MCP servers** (remote HTTP/SSE servers are excluded) so you can toggle each server's sandbox on or off with one click.
  - Includes bulk **Sandbox all local servers** / **Unsandbox all local servers** actions (when multiple local servers are configured) and a shortcut to **MCP Sandbox settings...**.
- **Header Toggle Button** (in the window titlebar, enabled by default):
  - Shows `MCP <sandboxed>/<local>` with green (all sandboxed), amber (partially sandboxed), or red (off / unavailable) styling.
  - Clicking it toggles all local MCP servers between sandboxed and unsandboxed (or opens settings if `srt` is unavailable or no local servers are configured).
- Both controls can be shown or hidden from **Settings → MCP Sandbox → Overview & Quick Actions** using the **Show prompt bubble** and **Show header toggle button** switches.

Open **Settings → MCP Sandbox**:

- **Overview & Quick Actions**:
  - **Show prompt bubble** and **Show header toggle button** switches (both on by default).
  - One-click **Sandbox all local**, **Unsandbox all**, and **Apply template to all** buttons.
  - **Open mcp-sandbox.json** button (auto-creates `mcp-sandbox.json` with defaults if it does not exist yet).
  - **Configuration error (fail-closed active)** banner if `mcp-sandbox.json` fails to parse.
- **Default Template**:
  - Collapsed by default behind **Configure / Collapse** (shows a summary of domain, `allowRead`, and `allowWrite` counts while collapsed).
  - Load a built-in preset (`strict`, `workspace`, `networked-npm`) or customize individual fields and click **Save template**.
- **Local MCP Servers**:
  - Displays each local server's live connection status (`connected`, `failed`, `disabled`, etc.) and whether it uses `Default template` or `Modified`.
  - **Logs**: Expandable, scrollable per-server log viewer with keyword search, **All / Allowed / Blocked** filters, **Refresh**, and **Clear**.
  - **Configure / Collapse**: Inline per-server editor with **Preview srt JSON** (shows user rules JSON; mandatory protected paths are added on write) and **Apply template** (saves the server's customized rules and reloads MCP; unsaved edits are preserved across background status refreshes).
  - **Switch**: Enables or disables `srt` sandboxing for that server (disabled when `srt` is unavailable).
- **Remote MCP Servers**:
  - Separate section below local servers, collapsed by default behind **Show / Hide**, listing remote HTTP/SSE servers as non-sandboxable.
- **Links**:
  - Quick links to the GitHub repository and issue tracker.

### Desktop Command Palette

- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`

## OpenCode TUI

Open the Command Palette (`Ctrl+P` or `/`) and search for **MCP Sandbox**:

- `MCP Sandbox: Manage servers` — interactive dialog to run bulk actions, edit the default template, or manage individual local servers:
  - Toggle `srt` sandbox on/off
  - Apply default template
  - Customize sandbox config fields interactively
  - View generated `srt` settings JSON
  - **View sandbox logs (allowed / blocked)**
  - **Clear sandbox logs**
- `MCP Sandbox: Sandbox all local servers`
- `MCP Sandbox: Unsandbox all local servers`
- `MCP Sandbox: Apply template to all local servers`
- `MCP Sandbox: Edit default template`
- `MCP Sandbox: Show status` — displays runtime info, server sandbox states, and any `Config error`
