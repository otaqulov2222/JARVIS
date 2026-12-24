# JARVIS Phase 2.3.6 — Telegram PID Root Cause Report

**Date:** 2026-12-24  
**Observed Live Error:** `target_pid_mismatch` — `Telegram PID o‘zgardi - xabar yuborilmadi.`

## 1. Live Environment Snapshot (Read-Only)

- Running Telegram process: **`PID 31840`**, `MainWindowHandle: 0` (from isolated shell), `Path: C:\Users\VAKSINA\AppData\Roaming\Telegram Desktop\Telegram.exe`.
- Current agent shell desktop: **`exebox-JFLV5WSGUAAISGQPA25BCMWDGR`** (isolated desktop — NOT `Default`).
- Live Bridge `/providers`: `selected: "auto"`, `active: null`, `model: "openrouter/free"` (no chat sent yet since last Bridge restart; `openrouter: 1082 ms`, `groq: 436 ms`, `gemini: 426 ms` health probes only).

## 2. Exact Root Causes Found

1. **Cross-process title-only window matching (`bridge/windows/app-registry.mjs:366-373`):**  
   `if (-not $matchPid -and $t)` matched **any unrelated window** whose title contained `"Telegram"` (Chrome tab, Explorer, Antigravity, etc.), returning a non-Telegram PID that failed the downstream PID check in `TelegramAdapter`.
2. **Two-step stale PID/HWND handoff (`bridge/windows/telegram-adapter.mjs:245-320`):**  
   `sendMessage()` called `appRegistry.launch()` in one PowerShell spawn and passed the returned `expectedHwnd`/`expectedPid` into a second PowerShell spawn instead of re-discovering and binding `Telegram.exe` → `HWND → actualPid` atomically immediately before focus and UIA inspection.
3. **False `Yakunlangan` badge on failure (`src/lib/bridge.ts` + `src/App.tsx:244-257` + `bridge/ai/orchestrator.mjs:247-250, 579`):**  
   - `orchestrator.mjs` unconditionally ran `transition(TASK_STATES.COMPLETED)` even when `telegram_send_message` returned `ok: false` or `verified: false`.
   - `src/lib/bridge.ts` discarded `msg.taskState` and `msg.verified`.
   - `src/App.tsx` hardcoded `status: 'completed', verified: false` on every `done` event.
4. **Unicode replacement characters (`\uFFFD`) (`bridge/windows/native-runner.mjs` + `telegram-adapter.mjs:318`):**  
   - Non-ASCII Uzbek literals were embedded inside PowerShell `-Command <string>` (vulnerable to Windows PowerShell 5.1 ACP/OEM codepage corruption).
   - `stdout.on('data', d => stdout += d.toString('utf8'))` decoded chunk-by-chunk, splitting multi-byte UTF-8 characters across chunk boundaries.
5. **Saved Messages alias gap (`bridge/windows/telegram-adapter.mjs`):**  
   UIA tree search checked only `plan.contact.toLowerCase()` (`"saved messages"`), ignoring `"Избранное"` and `"Saqlangan xabarlar"`.
