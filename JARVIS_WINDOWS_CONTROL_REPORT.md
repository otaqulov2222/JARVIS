# JARVIS Phase 2.0 — Windows Computer Intelligence Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**OS Tested:** Microsoft Windows 10 Pro (`10.0.19045.0`), `x64`, PowerShell `5.1.19041.6456`, Node.js `v26.14.0`, `isAdmin: false`  
**Security Baseline:** `ALLOW_WRITES=false`, `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`

---

## 1. Architecture & Implementation Summary

All OS execution stays strictly inside the local Node.js Bridge via fixed, pre-authored Windows-native templates. Cloud AI models only emit structured tool requests that pass through `ToolRegistry`, `bridge/policy.mjs`, `ApprovalEngine`, and `AuditLogger`.

### New Files
- **[bridge/windows/audit-log.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/audit-log.mjs)** — Append-only JSONL audit logger (`~/.jarvis/audit.jsonl`) + bounded in-memory ring buffer (`250` entries). Scrubs secrets via `redactSecrets()`. Records `at`, `tool`, `source`, `risk`, `decision`, `status`, `durationMs`, `argsPreview`, `verification`, and `error`.
- **[bridge/windows/native-runner.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/native-runner.mjs)** — Safe fixed-template PowerShell/.NET runner. Passes all dynamic arguments exclusively as JSON via `JARVIS_WIN_INPUT` env var (zero string interpolation / command injection). Enforces strict timeout, `AbortSignal` cancellation, process termination, and UTF-8 JSON output. Never requests admin elevation.
- **[bridge/windows/capabilities.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/capabilities.mjs)** — Native Windows implementations for Stages 1–9 with post-action verification.
- **[test/windows-control.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/windows-control.test.mjs)** — Automated security, policy, approval, audit, SSRF, key-validation, and cancellation tests.

### Updated Files
- **[bridge/ai/tool-registry.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs)** — Integrated `AuditLogger` + registered all **21** local/Windows tools across risk tiers (`low`, `medium`, `high`).
- **[bridge/brain.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs)** — Wired `capturesDir`, `auditLogger`, and WS frames `list_tools` / `get_audit`.
- **[bridge/server.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs)** — Initialized `~/.jarvis/captures` and `~/.jarvis/audit.jsonl`; added read-only HTTP endpoints: `GET /tools`, `GET /audit`, and `GET /windows/status`.
- **[test/brain-protocol.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/brain-protocol.test.mjs)** — Isolated legacy Claude SDK `/health` test using `JARVIS_USE_CLAUDE_SDK=1` so active `.env` keys do not mask legacy auth-state assertions.

---

## 2. Implemented Staged Capabilities (21 Registered Tools)

| Stage | Tools | Risk Tier | Enforcement |
|---|---|---|---|
| **1. System Info** | `system_info`, `app_state` | `low` | Auto-approved read-only |
| **2. Running Apps** | `win_running_apps` | `low` | Auto-approved read-only |
| **3. App Launch** | `open_approved_app` | `medium` | Strict allowlist (`notepad`, `calculator`, `explorer`, `chrome`, `edge`) + approval + PID/window verify |
| **4. Window Control** | `win_list_windows`, `win_active_window`, `win_focus_window` | `low` / `medium` | `win_focus_window` requires approval + verifies foreground `hwnd` |
| **5. Screen Capture** | `win_capture_screen` | `medium` | Approval required; confined to `~/.jarvis/captures`; non-empty PNG verified |
| **6. UI Automation** | `win_uia_inspect`, `win_uia_invoke` | `low` / `medium` | Uses `.NET UIAutomationClient`; invoke requires approval |
| **7. Input & Clipboard** | `win_mouse_action`, `win_keyboard_action`, `read_clipboard` | `high` / `medium` | Mouse/keyboard **hard-blocked** when `ALLOW_WRITES=false`; dangerous keys blocked; coordinates bounds-checked; target-window locked |
| **8. Workspace Files** | `workspace_list_dir`, `workspace_read_file`, `workspace_search_files`, `workspace_write_file` | `low` / `high` | Strictly confined via `bridge/policy.mjs` `pathProblem()`; **no delete tool**; write hard-blocked when `ALLOW_WRITES=false` |
| **9. Browser (Chrome MCP)** | `browser_status`, `browser_tabs`, `browser_read_page`, `open_approved_url` | `low` / `medium` | Reuses existing `bridge/chrome.mjs` read-only methods; URL launch SSRF-vetted + approval |

---

## 3. Automated Test & Build Results

- **Full test suite (`node --test`):** `50` tests — **49 passed, 0 failed, 1 skipped** (WSL-only test).
  - Caught & fixed 1 real bug during initial test run: `APPROVED_APPS` typo in `launchApprovedApp()` → `APPROVED_WINDOWS_APPS`.
  - Confirmed:
    - No shell (`bash`/`powershell`/`exec`/`cmd`) or delete tools exist in `ToolRegistry`.
    - High-risk tools (`win_mouse_action`, `win_keyboard_action`, `workspace_write_file`) return `blocked_read_only` when `ALLOW_WRITES=false`.
    - Medium-risk denial verified (`win_capture_screen` → `denied`).
    - SSRF blocked even after human approval (`http://127.0.0.1:8787/health` → `blocked host`).
    - Path escape (`../outside.txt`) and secret file (`.env`) blocked.
    - Dangerous keys (`ALT+F4`, `CTRL+ALT+DEL`, `WIN+R`, `CTRL+SHIFT+ESC`) blocked; SendKeys literals escaped.
    - `AuditLogger` persists redacted JSONL records.
    - `runWindowsScript` cancels cleanly on `AbortSignal`.
- **TypeScript + Vite build (`npm.cmd run build`):** **Passed** (`✓ built in 1.74s`).
- **Live Bridge endpoints (`http://127.0.0.1:8787`):**
  - `GET /windows/status` → `200`: `{"platform":"win32","windowsNative":true,"allowWrites":false,"capturesDir":"C:\\Users\\VAKSINA\\.jarvis\\captures","chromeBridgeAvailable":false,"toolCount":21,"auditCount":0}`
  - `GET /tools` → `200`: `count: 21`, `allowWrites: false`.
  - Multi-provider AI Brain preserved: `3 providers ready (OpenRouter, Groq, Google Gemini)`.

---

## 4. Live Windows Test Evidence (Actual Results on This Host)

Session diagnostic: `{"userInteractive":true,"processCount":258,"sessionId":1}`

| Test Case | Observed Live Result | Honest Status |
|---|---|---|
| **1. System Info** | Windows 10 Pro `19045`, 36 CPUs (`Xeon E5-2686 v4`), `65377 MB` RAM (`46219 MB` free), `1920x1080`, `isAdmin: false` | **PASS** |
| **2. Running Apps** | `{"count":0,"apps":[]}` (no visible desktop window handles exposed in this non-foreground shell desktop context) | **PASS (env-limited)** |
| **3. Active Window / List** | `{"found":false,"hwnd":0}` / `count: 0` (same non-foreground desktop context) | **PASS (env-limited)** |
| **4. Screen Capture** | `CopyFromScreen`: `"The handle is invalid"` (cannot grab screen DC from isolated/locked/non-default input desktop) | **BLOCKED BY DESKTOP CONTEXT** |
| **5. Chrome Bridge Status** | `available: false` (`Chrome extension bridge pipe is not running`) | **PASS (pipe absent)** |
| **6. Launch Approved App** | Launched `notepad` → `pid: 11296`, `hwnd: 2164838`, `title: "Безымянный – Блокнот"`, **`verified: true`** (cleanly closed afterwards) | **PASS** |
| **7a. Focus Sandbox Window** | Found `targetHwnd: 1116362`; returned **`verified: false`** (`activeHwnd: 0` — foreground lock prevented in this runner context) | **VERIFICATION HONEST** |
| **7b. UIA Inspect Sandbox** | Walked real WinForms window via `UIAutomationClient`: `found: true`, `count: 3`, `["ControlType.Window","ControlType.Pane","ControlType.Pane"]` | **PASS** |
| **7c/7d. Mouse & Keyboard** | Skipped safely because `focusSandbox.verified` was `false` (target-window lock prevented blind input) | **NOT EXECUTED (safety lock worked)** |
| **7e. UIA Invoke** | Found element but returned `"Element does not support InvokePattern."` | **LIMITATION** |
| **8. Policy Denial & Audit** | `keyboardBlockedReadOnly: true`, `mouseBlockedReadOnly: true`, `mediumApprovalDenied: true`, `auditEntries: 3` (`blocked_read_only`, `blocked_read_only`, `denied`) | **PASS** |

---

## 5. Security Findings & Remaining Limitations

1. **Non-foreground / locked desktop limitation (primary test blocker):** Although `sessionId: 1` and `userInteractive: true`, this execution context had no accessible foreground input desktop (`GetForegroundWindow() == 0`, `CopyFromScreen` → `"The handle is invalid"`). Consequently, **screen capture, active-window detection, foreground focus verification, and live mouse/keyboard input in a sandbox window must be re-tested directly from your unlocked, active Windows desktop terminal** running `npm start`.
2. **WinForms UIA invoke quirk:** `uiaInvokeElement` should inspect descendant `ControlType.Button` specifically (and fall back cleanly with a clear error when a matched wrapper pane lacks `InvokePattern`).
3. **Chrome extension pipe offline:** Stage 9 browser reading requires Google Chrome running with the Claude extension signed in (`\\.\pipe\claude-mcp-browser-bridge-<user>`).
4. **No high-risk write actions enabled:** `ALLOW_WRITES=false` remains active; `win_mouse_action`, `win_keyboard_action`, and `workspace_write_file` are blocked by policy until explicit controlled write workflows are approved.
5. **Groq TPM token budget:** Sending all 21 tool schemas + full system prompt increases input tokens per turn — keep an eye on Groq's `8,000` TPM free-tier limit (or expose only relevant tool subsets per intent in the next phase).

---

## 6. Recommended Next Phase
1. Run `npm start` from your **unlocked interactive Windows desktop** and verify: `win_capture_screen`, `win_active_window`, `win_list_windows`, `win_focus_window`, and UIA button invoke.
2. Add **intent-based dynamic tool selection** in `AgentOrchestrator` so tight-TPM free providers (like Groq `8,000` TPM) only receive the 3–5 relevant tool schemas per request.
3. Add a lightweight **Audit Viewer** drawer in Diagnostics (`D`) reading `/audit`.
