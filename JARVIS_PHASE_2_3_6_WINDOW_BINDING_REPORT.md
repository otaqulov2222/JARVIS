# JARVIS Phase 2.3.6 — Window Binding Report

**Date:** 2026-12-24  
**Files Updated:** [`bridge/windows/app-registry.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/app-registry.mjs#L348-L390), [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs#L412-L545)

## 1. Strict Atomic Binding Pipeline

1. **Executable path verification (`app-registry.mjs`):**  
   Removed cross-process title-only fallback (`if (-not $matchPid -and $t)`). Only windows owned by verified PIDs matching `exePath` (`C:\Users\VAKSINA\AppData\Roaming\Telegram Desktop\Telegram.exe`) are ever accepted.
2. **Atomic re-discovery inside `TelegramAdapter.sendMessage()`:**  
   - Discovers ALL running `Telegram` processes matching `exePath`.
   - Enumerates top-level visible windows owned strictly by those verified PIDs.
   - Selects the largest visible titled main window (`Area(hwnd)`).
   - Re-checks `IsWindow($hwnd)` and `GetWindowThreadProcessId($hwnd) == $boundPid` immediately before focus.
   - Focuses via `ShowWindow(SW_RESTORE)` + `BringWindowToTop` + `SetForegroundWindow`.
   - Revalidates `GetForegroundWindow() == $hwnd` AND owning PID matches `$boundPid` (`focus_lost` otherwise).
   - Preserves strict caller-supplied `expectedPid`/`expectedHwnd` rejection (`stale_window_binding`).
3. **Saved Messages alias resolution:**  
   UIA inspection checks ALL allowed aliases: `['Saved Messages', 'Избранное', 'Saqlangan xabarlar']`.

## 2. Verification Evidence

- Static invariant test in `test/phase-236-telegram-binding-and-utf8.test.mjs`: **PASS** (cross-process title-only fallback removed; `$pidMap.ContainsKey([int]$wpid)` enforced).
- Mocked `target_pid_mismatch` & `stale_window_binding` tests: **PASS** (zero `\uFFFD`, clean Uzbek errors, `verified: false`, `state: 'failed'`).
- Security invariant: PID/HWND validation was **strengthened**, never weakened.
