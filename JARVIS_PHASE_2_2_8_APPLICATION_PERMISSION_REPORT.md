# JARVIS Phase 2.2.8 — Application Permission & Launch Reliability Report

**Date:** 2026-12-24  
**Status:** `VERIFIED` (Policy, Registry, Single Dispatch, Standing T1) / `PARTIALLY VERIFIED` (Live Window Observation requires `Default` desktop)

## 1. Confirmed Root Causes of the Two Real Bugs

Evidence extracted directly from `C:\Users\VAKSINA\.jarvis\audit.jsonl`:

```json
{"at":"2026-12-24T05:56:01.194Z","tool":"open_approved_app","source":"windows","risk":"medium","decision":"approved","state":"verified","status":"ok","durationMs":6806,"argsPreview":"{\"app\":\"telegram\"}","verification":"{\"verified\":true,\"state\":\"verified\"}"}
{"at":"2026-12-24T05:56:56.183Z","tool":"open_approved_app","source":"windows","risk":"medium","decision":"approved","state":"started","status":"ok","durationMs":11680,"argsPreview":"{\"app\":\"antigravity\"}","verification":"{\"verified\":false,\"state\":\"started\"}"}
```

1. **Bug 1 — Repeated Approval Prompts for Trusted T1 Apps (Part F):**
   - Both `win_launch_app` and `open_approved_app` in `bridge/ai/tool-registry.mjs` hardcoded `risk: 'medium'`.
   - `ApprovalEngine` only auto-approved `risk: 'low'`, causing every single launch of `Telegram`, `Antigravity`, `Cursor`, `Chrome`, etc. to show a confirmation prompt.
2. **Bug 2 — Approval-Then-No-Launch / Slow `verified: false` (Part G):**
   - `InstalledAppRegistry.launch()` unconditionally executed `Start-Process -FilePath $exe` without checking if the app was already running and focusing its existing window (`ShowWindow(SW_RESTORE)` + `SetForegroundWindow`).
   - It relied solely on `Get-Process.MainWindowHandle`, which is `0` for tray-minimized Qt apps (`Telegram`) and multi-process Electron/Chromium helpers (`Antigravity`, `Cursor`, `Chrome`, `Edge`).
   - `open_approved_app` bypassed `defaultAppRegistry.launch()` for legacy `APPROVED_WINDOWS_APPS` keys.
   - `powershell` discovery matched 32-bit `SysWOW64` before 64-bit `System32`.
   - Running the Bridge inside a non-`Default` thread desktop (`exebox-...`) caused `EnumWindows` / `GetForegroundWindow` to return `0` with no explicit diagnostic.

## 2. Fixes Implemented

Backups saved under `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-8\`.

- **[bridge/ai/approval-engine.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/approval-engine.mjs):**
  - Added **one-time standing T1 permission** (`standingT1Apps = true`, `policyTier === 'T1_STANDING'`, auditable `decision: 'standing_t1_approved'`).
  - Added `resolvedIds` single-resolution guard so an approval ID can never be resolved/dispatched twice.
- **[bridge/ai/tool-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs):**
  - Added `resolveLaunchPolicy()` for both `win_launch_app` and `open_approved_app`:
    - Verified `C:\` **`T1`** apps → `risk: 'low'`, `policyTier: 'T1_STANDING'` (**ZERO per-launch prompt**).
    - **`T3`** apps (`powershell`) → `risk: 'medium'`, `policyTier: 'T3_EXPLICIT'` (**ALWAYS requires explicit owner approval**).
    - Unregistered / unknown / non-`C:` apps → **denied** (`denied_unregistered_app`).
  - Unified `open_approved_app` and `win_launch_app` through `appRegistry.launch()`.
  - Added `_inFlightDispatches` single-dispatch guard per `approvalId`.
  - Preserved hard block (`blocked_read_only`) on `win_mouse_action`, `win_keyboard_action`, and `workspace_write_file` when `ALLOW_WRITES=false`.
- **[bridge/windows/app-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/app-registry.mjs):**
  - Prefers 64-bit `System32` over `SysWOW64` for `powershell.exe`.
  - Added Win32 `EnumWindows` discovery across ALL matching PIDs + window titles, calling `ShowWindow(SW_RESTORE)` + `ShowWindow(SW_SHOW)` + `SetForegroundWindow` on already-running windows (`action: 'focused_existing'`) **before** spawning duplicates.
  - Detects `desktopMatchesInput` (`GetThreadDesktop` vs `OpenInputDesktop`); never stalls or fabricates `verified: true` when invoked from a non-`Default` desktop.
  - Added injectable `fileExistsFn` (defaults to `node:fs` `existsSync`) for deterministic unit testing.
- **[bridge/server.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs):** Added `GET /apps` returning all discovered verified `C:\` apps, `riskTier`, and `standingT1Apps: true`.

## 3. Live Verification Evidence

### `GET http://127.0.0.1:8787/apps` (`count = 92`, `standingT1Apps = true`)

| ID | Display Name | Risk Tier | Verified `C:\` Path |
|---|---|---|---|
| `telegram` | Telegram Desktop | **`T1`** | `C:\Users\VAKSINA\AppData\Roaming\Telegram Desktop\Telegram.exe` |
| `antigravity` | Antigravity | **`T1`** | `C:\Users\VAKSINA\AppData\Local\Programs\antigravity\Antigravity.exe` |
| `cursor` | Cursor | **`T1`** | `C:\Users\VAKSINA\AppData\Local\Programs\cursor\Cursor.exe` |
| `chrome` | Google Chrome | **`T1`** | `C:\Program Files\Google\Chrome\Application\chrome.exe` |
| `edge` | Microsoft Edge | **`T1`** | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` |
| `excel` | Microsoft Excel | **`T1`** | `C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE` |
| `word` | Microsoft Word | **`T1`** | `C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE` |
| `powerpoint` | Microsoft PowerPoint | **`T1`** | `C:\Program Files\Microsoft Office\root\Office16\POWERPNT.EXE` |
| `notepad` | Notepad | **`T1`** | `C:\Windows\System32\notepad.exe` |
| `calculator` | Calculator | **`T1`** | `C:\Windows\System32\calc.exe` |
| `explorer` | File Explorer | **`T1`** | `C:\Windows\explorer.exe` |
| `powershell` | Windows PowerShell | **`T3`** | `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe` (**x64 fixed!**) |

### Live `open_approved_app('telegram')` Test

```json
{
  "prompts": 0,
  "ok": true,
  "decision": "standing_t1_approved",
  "state": "started",
  "verified": false,
  "action": "launched",
  "alreadyRunning": false,
  "processSeen": true,
  "windowVisible": false,
  "pid": 23588,
  "hwnd": 0,
  "desktopMatchesInput": false,
  "desktopNote": "Bridge thread desktop (exebox-7YMM3UK6VHSF25HPKLVB574UEX) differs from interactive desktop (Default); process observed but window handle requires Default desktop."
}
```

- **`prompts: 0`** — Standing T1 permission eliminated the repeated approval dialog!
- **`verified: false`, `state: "started"`** — Honest reporting: because the Bridge spawned inside an agent sandboxed desktop (`exebox-...`), it correctly refused to fake window visibility on `Default`.
- **Owner live test needed:** Start `bridge/server.mjs` from a normal unlocked Windows PowerShell terminal on the `Default` desktop to confirm `desktopMatchesInput: true` and `focused_existing` / `verified: true` with real `HWND` for closed and tray-minimized `Telegram`, `Cursor`, `Antigravity`, and `Chrome`.
