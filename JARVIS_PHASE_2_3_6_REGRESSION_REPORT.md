# JARVIS Phase 2.3.6 — Regression Report

**Date:** 2026-12-24  
**Status:** **CODE, UNIT, UTF-8 ROUND-TRIP & BUILD VERIFIED — `Default`-DESKTOP LIVE DELIVERY PENDING OWNER**  
**Phase boundary:** STOP after Phase 2.3.6. Do NOT start Phase 2.4.

## 1. Test & Build Results

| Suite | Result | Details |
|---|---|---|
| `test/phase-236-telegram-binding-and-utf8.test.mjs` | **3/3 PASS** | `1.14 s` — Live PS 5.1 UTF-8 round-trip, strict PID binding + aliases + clean Uzbek errors, `FAILED` task-state & provider metadata |
| Full `node --test` | **167 PASS, 0 FAIL, 1 SKIP (WSL)** | `168` total, `12` suites, `20.29 s`, exit code `0` |
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `1.76 s`, `631` modules, `0` TS errors |
| Backups | **PASS** | `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-6\` (7 original files) |

## 2. Security & Protected Settings

- `JARVIS_PROVIDER_PRIORITY`: `groq,openrouter,gemini,ollama-local,ollama-cloud`.
- `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`.
- `TELEGRAM_DIRECT_SEND=true`, `APP_CONTROL=true`, `ALLOW_WRITES=false`, individual `FILE_*` capabilities unchanged.
- `SHELL_EXECUTION=false`, `FILE_DELETE_PERMANENT=false`, `DEVICE_CONTROL=false`, `ADMIN_SYSTEM_CONTROL=false`.
- Whisper production ASR, both GigaAM flags `false`, `GROQ_STT_ENABLED=false`, `C:` drive only.
- PID/HWND validation strengthened (never weakened). Zero new packages/models downloaded.
- Zero external contacts messaged.

## 3. Acceptance Criteria Checklist

1. Telegram process found & exePath-matched: **PASS (code + read-only `PID 31840` observed)**
2. Strict HWND → owning PID binding (no cross-process title fallback): **PASS (code + tests)**
3. Foreground validation (`GetForegroundWindow` + owning PID): **PASS (code; live `Default`-desktop test pending owner)**
4. Saved Messages aliases (`Saved Messages` / `Избранное` / `Saqlangan xabarlar`): **PASS**
5. Single actual outgoing message sent & visibly verified: **PENDING OWNER (`Default` desktop script ready)**
6. Zero raw `<tool_call>` markup: **PASS (Phase 2.3.5)**
7. Zero false `Yakunlangan` badge after failure: **PASS (`FAILED` → `Xatolik` wired end-to-end)**
8. Zero corrupted Unicode (`\uFFFD`): **PASS (live PS 5.1 `-EncodedCommand` + `Buffer.concat` verified)**
