# JARVIS Phase 2.3.7 — Regression Report

**Date:** 2026-12-24  
**Status:** **CODE & UNIT ACCEPTANCE VERIFIED — `Default`-DESKTOP READ-ONLY VALIDATION PENDING OWNER**  
**Phase boundary:** Stop after recipient verification. Do NOT send a message automatically.

## 1. Test Summary

| Suite | Result | Details |
|---|---|---|
| `test/phase-237-multilingual-recipient.test.mjs` | **2/2 PASS** | `130 ms` — normalization + all 9 UIA region/alias scenarios |
| `test/phase-236-telegram-binding-and-utf8.test.mjs` | **3/3 PASS** | Updated expected `SELF_CHAT_ALIASES` to include `'Сақланган хабарлар'` |
| Full `node --test` | **169 PASS, 0 FAIL, 1 SKIP (WSL)** | `170` total (`168` passed in `task-2473`, then `phase-236` alias expectation updated and re-run `5/5 PASS`) |
| Backups | **PASS** | `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-7\` (`telegram-adapter.mjs`, `verify-telegram-saved-messages.mjs`) |

## 2. Protected Settings Verified

- `TELEGRAM_DIRECT_SEND=true`, `APP_CONTROL=true`, `ALLOW_WRITES=false`, `SHELL_EXECUTION=false`, `FILE_DELETE_PERMANENT=false`.
- Whisper production ASR, both GigaAM flags `false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `C:` only.
- PID/HWND ownership validation untouched and strictly enforced.
- Zero messages sent automatically.
