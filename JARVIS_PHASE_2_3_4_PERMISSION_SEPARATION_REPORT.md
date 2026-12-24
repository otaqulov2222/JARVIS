# JARVIS Phase 2.3.4 — Permission Separation Report

**Date:** 2026-12-24  
**Architecture:** 14 independently persisted, revocable capabilities in `ScopedPermissionStore` (`C:\Users\VAKSINA\.jarvis\permissions.json`), completely decoupled from global `ALLOW_WRITES`.

## 1. Effective Permission Matrix (`C:\Users\VAKSINA\.jarvis\permissions.json`)

| Capability | Persisted Value | Global `ALLOW_WRITES` Required? | Behavior |
|---|---:|---:|---|
| `FILE_READ` | **`true`** | No | Read user files on `C:` (secrets & system paths blocked) |
| `FILE_CREATE` | **`true`** | No | Create files/folders on `C:` with verification |
| `FILE_EDIT` | **`true`** | No | Edit existing files with auto-backup + atomic write + verify |
| `FILE_OVERWRITE` | **`true`** | No | Replace files with automatic recoverable backup |
| `FILE_RENAME` | **`true`** | No | Rename files/folders within parent directory |
| `FILE_MOVE` | **`true`** | No | Move files/folders on `C:` with hash verification |
| `FILE_DELETE_RECOVERABLE` | **`true`** | No | Move user files to Windows Recycle Bin (recoverable!) |
| `WORKSPACE_EDIT` | **`true`** | No | Edit approved workspace/project files |
| `APP_CONTROL` | **`true`** | No | Standing T1 installed app launch/focus (`standingT1Apps`) |
| `TELEGRAM_DIRECT_SEND` | **`true`** | No | Scoped direct send only (single verified contact, no bulk/dup) |
| `FILE_DELETE_PERMANENT` | **`false`** | Yes / explicit | Permanent deletion bypassing Recycle Bin remains blocked |
| `SHELL_EXECUTION` | **`false`** | Yes / explicit | Unrestricted shell execution remains blocked |
| `DEVICE_CONTROL` | **`false`** | Yes / explicit | Global mouse/keyboard (`win_mouse_action`, `win_keyboard_action`) blocked |
| `ADMIN_SYSTEM_CONTROL` | **`false`** | Yes / explicit | Admin/system/registry/firewall changes blocked |

- Global `ALLOW_WRITES` remains **`false`**.
- `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`, `GROQ_STT_ENABLED=false`, Whisper production ASR, GigaAM flags `false`.

## 2. Enforcement & API Surface

- `ApprovalEngine` (`bridge/ai/approval-engine.mjs`) evaluates scoped capability tiers **before** the generic `risk === 'high' && !allowWrites` hard block, and fails closed whenever a capability is `false` or unconfigured.
- `GET /permissions` returns `allowWrites`, `freeOnly`, `groqSttEnabled`, `standingT1Apps`, `telegramDirectSend`, and full `capabilities` map.
- `POST /permissions/capabilities` updates strictly allowlisted capability flags atomically (temp write + rename) without ever toggling global `ALLOW_WRITES`.
- `POST /permissions/telegram` continues controlling `TELEGRAM_DIRECT_SEND` independently.
- **Note:** Restart `PID 24176` in the owner's `Default`-desktop PowerShell window so the live port `8787` process exposes the new `capabilities` schema and `POST /permissions/capabilities`.
