# JARVIS Phase 2.0.1 — Interactive Desktop, Screen Intelligence, UIA & Chrome Bridge Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Security Baseline:** `ALLOW_WRITES=false`, `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`, `isAdmin: false`  
**Phase 2.1 Gate:** **HOLD** — do not start Phase 2.1 until interactive-desktop items marked **NOT TESTED** below are verified from an unlocked `WinSta0\Default` terminal.

---

## 1. Root Cause Diagnoses (Measured Live Evidence)

### A. Why `GetForegroundWindow() = 0`, `EnumWindows() = 0`, and `CopyFromScreen` Failed
Measured directly via `GET /windows/diagnostics` and Win32 `GetProcessWindowStation` / `GetThreadDesktop` / `OpenInputDesktop`:
```json
{
  "processSessionId": 1,
  "userInteractive": true,
  "windowStation": "WinSta0",
  "threadDesktop": "exebox-OVS3SWPICWLKQCRPHQLBTND72H",
  "inputDesktop": "Default",
  "desktopMatchesInput": false,
  "logonUiRunning": false,
  "foregroundHwnd": 0,
  "isAdmin": false,
  "integrityLevel": "Medium Mandatory Level",
  "screenCaptureReady": false,
  "windowsGraphicsCaptureTypeAvailable": true
}
```
- **Exact cause:** The user IS logged in and unlocked (`console VAKSINA 1 Active`, `logonUiRunning: false`, `inputDesktop: "Default"`). However, this tool execution environment runs subprocesses on an **isolated ephemeral desktop object (`exebox-...`)** rather than `WinSta0\Default`. On Windows, `GetForegroundWindow()`, `EnumWindows()`, `CopyFromScreen()`, `SendKeys`, and cross-thread UIA operate strictly inside the thread's attached desktop.
- **Security compliance:** We did **not** attempt to escape or bypass the sandbox desktop boundary (`SetThreadDesktop`).

### B. Why `chromeBridgeAvailable = false`
Measured directly against Chrome installs, profiles, registry Native Messaging Hosts, and named pipes:
- Google Chrome installed: **`true`** (`C:\Program Files\Google\Chrome\Application\chrome.exe`)
- Chrome running processes: **`40`**
- Claude for Chrome extension (`fcoeoabgfenejglbffodgkkbkcdhcgfn`): **NOT installed in any Chrome profile** (`extensionProfiles: []`)
- HKCU `NativeMessagingHosts`: `com.microsoft.browsercore`, `com.microsoft.onedrive.nucleus.auth.provider` (**no Claude/Anthropic host registered**)
- Expected pipe `\\.\pipe\claude-mcp-browser-bridge-VAKSINA`: **absent** (only `chrome.sync.*` exists)

---

## 2. Changes Implemented in Phase 2.0.1

- **[bridge/windows/sandbox.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/sandbox.mjs)** *(new)* — Narrowly scoped `InputSandbox`:
  - **Never changes global `ALLOW_WRITES=false`.**
  - Requires exact triple identity match: positive integer `hwnd` + positive integer `pid` + exact title **`JARVIS-SAFE-SANDBOX`**.
  - Short-lived token grant (`ttlMs`) with explicit `revoke()`, live foreground re-verification before every action, cursor bounds confined to the sandbox window rect, dangerous-key blocking, `IsPassword` field refusal, and full `AuditLogger` recording.
- **[bridge/windows/capabilities.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/capabilities.mjs)**:
  - Added `getSessionDiagnostics()` (window station, thread/input desktop match, `LogonUI`, integrity/admin status, `Windows.Graphics.Capture` WinRT runtime probe, actionable message).
  - Added `getDisplayInfo()` (`Screen.AllScreens` enumeration: device name, primary flag, bounds, working area, bpp).
  - Upgraded `uiaInspectWindow()` to report `isPassword` and actual `supportedPatterns` per node.
  - Added `uiaPerformAction()` supporting all 5 requested patterns (`invoke`, `toggle`, `select`, `set_value`, `expand`/`collapse`), refusing `IsPassword` elements, reading back state/value for verification, and returning explicit `{ ok: false, errorCode: 'unsupported_pattern', supportedPatterns }` when unsupported.
  - Fixed PowerShell here-string closing footer indentation (`"@` at column 0) in `capabilities.mjs` and `sandbox.mjs`.
- **[bridge/ai/tool-registry.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs)** — Registered `win_displays` (`low`), `win_screen_health` (`low`), and `win_uia_action` (`medium`). Total registered tools: **24** (zero shell/delete tools).
- **[bridge/server.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs)** — Added `GET /windows/diagnostics` returning session health, displays, Chrome pipe status, tool count, and audit count (zero secrets).
- **[test/phase-201.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-201.test.mjs)** *(new)* — Unit & security tests for `InputSandbox` and `uiaPerformAction`.

---

## 3. Test Matrix (Honest Status: PASS / FAIL / NOT TESTED)

- **Automated Test Suite (`node --test`):** `53` tests — **52 passed, 0 failed, 1 skipped** (WSL-only).
- **TypeScript + Vite Build (`npm.cmd run build`):** **PASS** (`✓ built in 1.65s`).

| # | Test Item | Status | Evidence |
|---|---|---|---|
| 1 | **Active window detection & desktop diagnosis** | **PASS (diagnosis) / NOT TESTED (live desktop)** | Accurately detected `threadDesktop: "exebox-..."` ≠ `inputDesktop: "Default"`, `foregroundHwnd: 0`. Real foreground detection requires running on `WinSta0\Default`. |
| 2 | **Display enumeration & screen health** | **PASS** | `GET /windows/diagnostics` → `200`, `1` display `\\.\DISPLAY1` (`1920x1080`, `32bpp`, working area `1920x1040`), `windowsGraphicsCaptureTypeAvailable: true`. |
| 2b | **Screen capture (`CopyFromScreen`)** | **NOT TESTED (desktop-isolated)** | Correctly reported `screenCaptureReady: false` in `exebox` desktop (`CopyFromScreen` → `"The handle is invalid"`). Must be tested on `WinSta0\Default`. |
| 3 | **UI element enumeration (cross-process)** | **PASS (Phase 2.0) / NOT TESTED (Default desktop)** | `exebox` isolated desktop exposed `treeCount: 0` for `WinForms` descendants (`FromHandle` returned root only). |
| 4 | **Supported UIA patterns (code + validation)** | **PASS (unit/contract) / NOT TESTED (live `Default` desktop)** | All 5 patterns implemented (`invoke`, `toggle`, `select`, `set_value`, `expand`/`collapse`) with explicit `unsupported_pattern` + `IsPassword` refusal. Validation tests pass. Live execution on `WinSta0\Default` pending. |
| 5 | **Approved sandbox keyboard input** | **PASS (mock/security) / NOT TESTED (live `Default` desktop)** | `InputSandbox` enforces exact `hwnd`+`pid`+`JARVIS-SAFE-SANDBOX`, blocks `ALT+F4`/bad token/identity mismatch, preserves `ALLOW_WRITES=false`. Live desktop keystroke pending. |
| 6 | **Approved sandbox mouse input** | **PASS (mock/security) / NOT TESTED (live `Default` desktop)** | Enforces bounds inside sandbox window rect itself and live foreground identity. Live desktop click pending. |
| 7 | **Cancellation and timeout** | **PASS** | `runWindowsScript honours AbortSignal cancellation cleanly` (`88 ms`). |
| 8 | **Policy denial** | **PASS** | `win_mouse_action`, `win_keyboard_action`, `workspace_write_file` → `blocked_read_only`; `.env` and `../outside.txt` blocked; SSRF blocked after approval. |
| 9 | **Audit logging** | **PASS** | `AuditLogger` persists redacted JSONL records for every allowed, denied, blocked, revoked, and failed call. |
| 10 | **Chrome bridge connectivity** | **FAIL (prerequisites absent)** | Chrome extension `fcoeoabgfenejglbffodgkkbkcdhcgfn` not installed; Claude Native Messaging Host not registered in `HKCU`; named pipe absent. |

---

## 4. Screen Capture Evaluation (`CopyFromScreen` vs `Windows.Graphics.Capture`)
- **`GDI CopyFromScreen`:** Implemented, simple, zero extra dependencies, requires attached unlocked `WinSta0\Default` desktop.
- **`Windows.Graphics.Capture` (WGC):** Type check confirmed **`windowsGraphicsCaptureTypeAvailable: true`** on this Windows 10 Pro host. WGC adds yellow capture-border consent indicators and better GPU/window capture on `WinSta0\Default`, but requires WinRT interop (native C#/.NET wrapper or helper binary) rather than PowerShell 5.1 alone. It is **not** falsely claimed as implemented yet.

---

## 5. Exact Steps for You to Complete Interactive Verification (Before Phase 2.1)
From your **unlocked Windows Terminal / PowerShell** (so `threadDesktop === "Default"`):
1. Start JARVIS: `cd c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main && npm.cmd start`
2. Check diagnostics: `Invoke-RestMethod http://127.0.0.1:8787/windows/diagnostics`
   - Confirm `session.desktopMatchesInput: true` and `session.screenCaptureReady: true`.
3. Test `win_capture_screen`, `win_active_window`, `win_list_windows`, and UIA patterns in Chrome at `http://localhost:5173/`.
4. *(Optional, for Stage 9 Chrome MCP):* Install the Claude for Chrome extension (`fcoeoabgfenejglbffodgkkbkcdhcgfn`), sign in, and ensure its Native Messaging Host is registered.
5. Once those live desktop checks return `PASS`, proceed to **Phase 2.1**.
