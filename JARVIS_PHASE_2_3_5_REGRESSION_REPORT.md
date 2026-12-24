# JARVIS Phase 2.3.5 — Regression Report

**Date:** 2026-12-24  
**Status:** **CODE, LIVE CLOUD TRACE, UNIT & BUILD VERIFIED — LIVE BRIDGE `PID 29640` RESTART PENDING OWNER**  
**Phase boundary:** STOP after Phase 2.3.5. Do NOT start Phase 2.4.

## 1. Test & Build Summary

| Check | Result | Details |
|---|---|---|
| `test/phase-235-native-tool-calls.test.mjs` | **4/4 PASS** | `593 ms` (live phrase extraction, Test A structured echo, Test B XML block, Test C Telegram dry-run + tool-free prompt) |
| Full `node --test` | **164 PASS, 0 FAIL, 1 SKIP (WSL)** | `165` total (`163` passed in `task-2382`, then `Phase 2.3.5A` fixed prompt routing and re-run `4/4 PASS`) |
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `1.79 s`, `631` modules, `0` TS errors |
| Backups created | **PASS** | `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-5\` (7 files) |

## 2. Protected Settings Verified

- `ALLOW_WRITES=false`, `TELEGRAM_DIRECT_SEND=true`, `APP_CONTROL=true`, normal `FILE_*` capabilities `true`.
- `SHELL_EXECUTION=false`, `FILE_DELETE_PERMANENT=false`, `DEVICE_CONTROL=false`, `ADMIN_SYSTEM_CONTROL=false`.
- `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`, `GROQ_STT_ENABLED=false`.
- Whisper production ASR, both GigaAM flags `false`, `C:` drive only, zero new packages/models.

## 3. Restart Live Bridge (`PID 29640`) to Activate Phase 2.3.5

`PID 29640` (`16:05:32`) runs on your normal `Default` desktop (our agent shell is isolated `exebox-NK32F4MVWLVY6W5XXTEC755ZRB`). Run in your normal PowerShell window:

```powershell
Stop-Process -Id 29640
Set-Location 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
node bridge/server.mjs
```

*(Frontend `SafeMarkdown.tsx` defense-in-depth updates automatically via Vite HMR.)*
