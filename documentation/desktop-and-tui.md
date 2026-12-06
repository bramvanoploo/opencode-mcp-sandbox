# Desktop UI & TUI Commands

## OpenCode Desktop

Open **Settings → MCP Sandbox**:

- **Overview & Quick Actions**:
  - One-click **Sandbox all local**, **Unsandbox all**, and **Apply template to all** buttons.
  - **Open mcp-sandbox.json** button (auto-creates `mcp-sandbox.json` with defaults if it does not exist yet).
  - **Configuration error (fail-closed active)** banner if `mcp-sandbox.json` fails to parse.
- **Default Template**:
  - Collapsed by default behind **Configure / Collapse** (shows a summary of domain, `allowRead`, and `allowWrite` counts while collapsed).
  - Load a built-in preset (`strict`, `workspace`, `networked-npm`) or customize individual fields and click **Save template**.
- **Local MCP Servers**:
  - Displays each local server's live connection status (`connected`, `failed`, `disabled`, etc.) and whether it uses `Default template` or `Modified`.
  - **Logs**: Expandable per-server log viewer with **All / Allowed / Blocked** filters, **Refresh**, and **Clear**.
  - **Configure / Collapse**: Inline per-server editor with **Load default template**, **Preview srt JSON**, and **Save & reload MCP** (unsaved edits are preserved across background status refreshes).
  - **Apply template**: Resets that server back to the default template.
  - **Switch**: Enables or disables `srt` sandboxing for that server.
- **Remote MCP Servers**:
  - Separate section below local servers, collapsed by default behind **Show / Hide**, listing remote HTTP/SSE servers as non-sandboxable.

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
