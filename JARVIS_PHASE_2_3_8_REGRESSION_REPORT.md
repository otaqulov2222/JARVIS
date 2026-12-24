# JARVIS Phase 2.3.8 — Regression Report

**Date:** 2026-12-24  
**Status:** **CODE & UNIT VERIFIED — `Default`-DESKTOP UIA DUMP & VERIFICATION PENDING OWNER**  
**Phase boundary:** Stop after verified recipient detection. Do NOT send a message.

## 1. Test Results

| Suite | Result | Details |
|---|---|---|
| `test/phase-238-active-header.test.mjs` | **PASS** | `Развернуть`/`Свернуть`/`Закрыть`/`Меню`/`Поиск`/`36` excluded; `TitleBar` descendant rejected; real `Избранное` verified; wrong chat reports `Kozim aka SHERIK` (not `Развернуть`) |
| `test/phase-237-multilingual-recipient.test.mjs` | **2/2 PASS** | All 9 normalization/region scenarios |
| `test/phase-236-telegram-binding-and-utf8.test.mjs` | **3/3 PASS** | UTF-8 round-trip, strict PID binding, `FAILED` task-state propagation |
| Full `node --test` | **170 PASS, 0 FAIL, 1 SKIP (WSL)** | `171` total, `12` suites, `20.75 s`, exit code `0` |
| Backups | **PASS** | `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-8\` |

## 2. Protected Settings Verified

- `TELEGRAM_DIRECT_SEND=true`, `APP_CONTROL=true`, `ALLOW_WRITES=false`, `SHELL_EXECUTION=false`, `FILE_DELETE_PERMANENT=false`.
- Whisper production ASR, GigaAM flags `false`, `FREE_ONLY=true`, `C:` only.
- PID/HWND verification untouched and strictly enforced.
- Zero messages sent.
