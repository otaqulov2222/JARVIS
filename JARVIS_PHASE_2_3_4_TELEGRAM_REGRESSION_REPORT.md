# JARVIS Phase 2.3.4 — Telegram Regression Report

**Date:** 2026-12-24  
**Scope:** Unit/mock verification of Telegram direct-send permission separation and safety guards (ZERO messages sent to real contacts).

## 1. Test Cases Verified (`test/phase-234-permissions-and-fileops.test.mjs`)

| # | Scenario | Expected | Actual | Status |
|---|---|---|---|---|
| 1 | `ALLOW_WRITES=false` + `TELEGRAM_DIRECT_SEND=true` (`Kozim aka SHERIK` / `"salom"`) | Approved via `TELEGRAM_DIRECT_SEND` | `ok: true`, `decision: "telegram_direct_send_approved"`, `launchCalls: 1` | **PASS** |
| 2 | Duplicate identical send within `dedupeWindowMs` | Blocked (`duplicate_send_blocked`), no second dispatch | `ok: false`, `code: "duplicate_send_blocked"`, `launchCalls: 1` | **PASS** |
| 3 | Stale PID/HWND binding (`expectedPid: 1111` vs `4444`) | Rejected (`stale_window_binding`) | `ok: false`, `code: "stale_window_binding"` | **PASS** |
| 4 | Ambiguous contact (`Ali` vs `['Ali Karimov', 'Ali Valiyev']`) | Rejected (`denied_ambiguous_contact`) | `ok: false`, `decision: "denied_ambiguous_contact"` | **PASS** |
| 5 | `win_mouse_action` while `ALLOW_WRITES=false` | Hard blocked | `ok: false`, `decision: "blocked_read_only"` | **PASS** |
| 6 | Revoking `TELEGRAM_DIRECT_SEND=false` | Immediately denied | `ok: false`, `decision: "no_ui_denied"` | **PASS** |
| 7 | System prompt reflects separated permissions | Lists `YOQILGAN`/`BLOKLANGAN`, forbids false read-only refusal | Regex verified | **PASS** |
| 8 | Permission persistence across `ScopedPermissionStore` reload | Survives restart | `reloaded.isTelegramDirectSendEnabled() === true` | **PASS** |

- Real contacts contacted: **0** (all Telegram tests used mocked adapter/runner).
- Full regression (`node --test`): **`160 PASS, 0 FAIL, 1 SKIP (WSL)`**.
