# JARVIS Phase 2.3.4 — File Permission Report

**Date:** 2026-12-24  
**Scope:** Independent user file-operation capabilities persisted under `C:\Users\VAKSINA\.jarvis\permissions.json`.

## 1. Enabled vs Protected Capabilities

- **Persisted ENABLED (`true`):**
  - `FILE_READ`, `FILE_CREATE`, `FILE_EDIT`, `FILE_OVERWRITE`, `FILE_RENAME`, `FILE_MOVE`, `FILE_DELETE_RECOVERABLE`, `WORKSPACE_EDIT`, `APP_CONTROL`, `TELEGRAM_DIRECT_SEND`
- **Persisted DISABLED (`false`):**
  - `FILE_DELETE_PERMANENT` (requires operation-specific confirmation)
  - `SHELL_EXECUTION` (separately protected)
  - `DEVICE_CONTROL` (separately protected)
  - `ADMIN_SYSTEM_CONTROL` (separately protected)

## 2. Registered Tools (`bridge/ai/tool-registry.mjs`)

When `permissionStore` is attached (live Bridge via `bridge/brain.mjs` and `catalogTools` in `bridge/server.mjs`):
- `workspace_list_dir`, `workspace_read_file`, `workspace_search_files` (read)
- `workspace_mkdir` (`FILE_CREATE`)
- `workspace_write_file` (`FILE_CREATE` / `FILE_OVERWRITE` — atomic write + auto-backup + SHA-256 verify)
- `workspace_edit_file` (`FILE_EDIT` — exact find/replace + auto-backup + atomic write + verify)
- `workspace_rename` (`FILE_RENAME`)
- `workspace_move` (`FILE_MOVE`)
- `workspace_trash_file` (`FILE_DELETE_RECOVERABLE` — Windows Recycle Bin ONLY)
- `workspace_restore_file` (`FILE_CREATE` — restores from backup copy or Windows Recycle Bin)

Backwards compatibility preserved: when `ToolRegistry` is constructed without `permissionStore` (as in legacy read-only tests), write/device actions remain `blocked_read_only`.

## 3. Persistence & Live Bridge Status

- Persisted atomically to `C:\Users\VAKSINA\.jarvis\permissions.json`.
- Live Bridge **`PID 24176`** (`15:21:01`, on owner's `Default` desktop) has **not yet been restarted** (agent shell runs in isolated `exebox-NK32F4MVWLVY6W5XXTEC755ZRB`). Restart `PID 24176` in your normal PowerShell window to activate all new tools and capabilities on port `8787`.
