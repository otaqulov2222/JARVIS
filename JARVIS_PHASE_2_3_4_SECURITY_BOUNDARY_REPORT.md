# JARVIS Phase 2.3.4 — Security Boundary Report

**Date:** 2026-12-24  
**Scope:** Hard security boundaries enforced by `validateUserFilePath()` and `ApprovalEngine`.

## 1. Hard-Blocked Paths & Targets (Verified)

| Test Input | Returned Code | Result |
|---|---|---|
| `D:\secret.txt` | `blocked_non_c_drive` | **BLOCKED** |
| `E:\data.txt` | `blocked_non_c_drive` | **BLOCKED** |
| `\\server\share\x.txt` | `blocked_unc_path` | **BLOCKED** |
| `C:\Windows\System32\drivers\etc\hosts` | `blocked_system_path` | **BLOCKED** |
| `C:\Program Files\test.exe` | `blocked_system_path` | **BLOCKED** |
| `<dir>\.env` | `blocked_secret_file` | **BLOCKED** |
| `<dir>\private.pem` | `blocked_secret_file` | **BLOCKED** |
| `C:\` (broad dir trash/rename/move) | `blocked_broad_directory` | **BLOCKED** |
| `C:\Users` (broad dir trash/rename/move) | `blocked_broad_directory` | **BLOCKED** |

Additional protected prefixes in `bridge/windows/file-ops.mjs`: `C:\Program Files (x86)`, `C:\ProgramData\Microsoft`, `C:\System Volume Information`, `C:\$Recycle.Bin`, `C:\Recovery`, `C:\Boot`, `C:\PerfLogs`, and credential dirs (`.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`, `.claude`, `.config/gh`, `.config/gcloud`).

## 2. Independent Capability Isolation

- Revoking `FILE_EDIT` immediately blocked `workspace_edit_file` (`blocked_read_only`) while leaving `FILE_CREATE` and `TELEGRAM_DIRECT_SEND` unaffected.
- `win_mouse_action` and `win_keyboard_action` remain hard-blocked while `ALLOW_WRITES=false`.
- `SHELL_EXECUTION`, `DEVICE_CONTROL`, `ADMIN_SYSTEM_CONTROL`, and `FILE_DELETE_PERMANENT` remain **`false`**.
- `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`, `GROQ_STT_ENABLED=false`, Whisper production ASR, GigaAM flags `false`.
- `C:` drive only (`93.37 GB` free observed during telemetry test; `D:`/`E:` never accessed). Zero new packages or model downloads.
