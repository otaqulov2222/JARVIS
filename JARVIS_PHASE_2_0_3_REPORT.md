# JARVIS Phase 2.0.3 — WPF UI Automation Repair Report (LIVE VERIFIED)

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Phase Status:** **LIVE VERIFIED** *(15/15 live checks PASS from `C:\Users\VAKSINA\.jarvis\phase-2-0-3-evidence.json`, 60/61 automated tests PASS [1 WSL skipped], production build PASS)*  
**Security Baseline:** `ALLOW_WRITES=false`, `isAdmin: false`, `InputSandbox` preserved, exact `HWND` + `PID` + `JARVIS-SAFE-SANDBOX` validation enforced, expiring token verified, `PasswordBox` (`IsPassword=True`) refusal verified, audit logging verified (`11` JSONL entries), no global keyboard/mouse enabled, no unrelated windows touched.  
**Phase 2.1 Gate:** **READY FOR REVIEW — Phase 2.1 NOT started.**

---

## 1. Files Changed / Added (Preserved Unchanged)

| File | Summary |
|---|---|
| [scripts/sandbox-window.ps1](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/sandbox-window.ps1) | Windows PowerShell 5.1 + WPF (`PresentationFramework`, `PresentationCore`, `WindowsBase`), exact title `JARVIS-SAFE-SANDBOX`, stable `AutomationProperties.AutomationId` on all 7 controls (`btnConfirm`, `chkFeature`, `radOptionA`, `txtInput`, `cmbItems`, `treePanel`, `txtSecret`), exact 12-field JSON schema written atomically as UTF-8 **without BOM** (`UTF8Encoding($false)` + `File::Replace(..., [NullString]::Value, $true)` / `File::Move`). |
| [bridge/windows/capabilities.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/capabilities.mjs) | Upgraded `uiaInspectWindow` and `uiaPerformAction`: `AutomationElement.FromHandle(hwnd)` → `FindAll(TreeScope.Descendants, ...)` with `TreeWalker.ControlViewWalker` and `TreeWalker.RawViewWalker` fallback; `isNumericHwndAutomationId()` rejects numeric child HWND proxies; `expectedPid` and `strictTitle` verified inside PowerShell; unsafe `matches.Item(0)` fallback removed; explicit `IsPassword` and `unsupported_pattern` refusals; before/after values reported on all 5 patterns. |
| [bridge/ai/tool-registry.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs) | Added optional `expectedPid` and `strictTitle` fields to `win_uia_action` schema. |
| [scripts/verify-sandbox.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/verify-sandbox.mjs) | Phase 2.0.3 verifier saving evidence to `C:\Users\VAKSINA\.jarvis\phase-2-0-3-evidence.json` and audit log to `C:\Users\VAKSINA\.jarvis\audit-phase-203.jsonl`. |
| [test/phase-203.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-203.test.mjs) | 4 automated contract tests covering WPF structure/AST parse, numeric HWND rejection, discovery/identity templates, and `InputSandbox` wrong HWND/PID, token expiration, and audit logging. |

---

## 2. Automated Verification — PASS (Previously Executed)

| # | Check | Status | Evidence |
|---|---|---|---|
| 1 | WPF XAML instantiation (`XamlReader::Load` in PS 5.1) | **PASS** | All 7 controls instantiated with exact `AutomationId`s and `Title=JARVIS-SAFE-SANDBOX`. |
| 2 | PowerShell AST parse (`scripts/sandbox-window.ps1`) | **PASS** | 0 parse errors. |
| 3 | JS syntax checks | **PASS** | `capabilities.mjs`, `tool-registry.mjs`, `verify-sandbox.mjs`, `phase-203.test.mjs` OK. |
| 4 | Numeric HWND rejection, walker templates, PID/title contract, `InputSandbox` expiry | **PASS** | `test/phase-203.test.mjs` (`4/4`). |
| 5 | BOM tolerance, missing file (`ENOENT`), malformed JSON, atomic zero-BOM create/overwrite | **PASS** | `test/sandbox-state.test.mjs` (`4/4`). |
| 6 | Full regression test suite (`node --test`) | **PASS** | `61` tests: **`60` passed, `0` failed, `1` skipped** (WSL-only), `duration_ms: 17325.1`. |
| 7 | Production build (`npm.cmd run build`) | **PASS** | `tsc -b && vite build` → `✓ built in 1.82s` (615 modules). |

---

## 3. Live Windows Verification — PASS (15/15 Checks)

**Source Evidence:** `C:\Users\VAKSINA\.jarvis\phase-2-0-3-evidence.json`  
**Executed At:** `2026-12-23T06:41:54.125Z`  
**Session:** `WinSta0\Default` (`processSessionId: 1`, `threadDesktop: "Default"`, `inputDesktop: "Default"`, `desktopMatchesInput: true`, `screenCaptureReady: true`, `isAdmin: false`, `foregroundHwnd: 1246440`)  
**Target Window:** `hwnd: 1180218`, `pid: 6212`, `title: "JARVIS-SAFE-SANDBOX"`  
**State File BOM Check (Live On-Disk):** `C:\Users\VAKSINA\.jarvis\sandbox-state.json` → `289` bytes, first 8 bytes `7B 22 74 69 74 6C 65 22` (`{"title"`), **`NO_BOM=True`**.

### Before / After Sandbox Window State (`sandbox-state.json`)

| Field | Before (`11:41:29.9227386+05:00`) | After (`11:42:07.8490673+05:00`) |
|---|---|---|
| `title` / `pid` / `hwnd` | `"JARVIS-SAFE-SANDBOX"` / `6212` / `1180218` | `"JARVIS-SAFE-SANDBOX"` / `6212` / `1180218` |
| `buttonClicks` | `0` | **`1`** |
| `buttonText` | `"RunAction"` | **`"Invoked: 1"`** |
| `checkBoxChecked` | `false` | **`true`** |
| `radioSelected` | `false` | **`true`** |
| `textValue` | `""` | **`"JARVIS-WPF-UIA-OK"`** |
| `comboSelected` | `""` | `""` *(expand/collapse tested; item selection not tested)* |
| `comboDroppedDown` | `false` | `false` *(collapsed back after expand)* |
| `treeExpanded` | `false` | `false` *(expanded `false → true`, then collapsed `true → false`)* |

### Live Test Results Matrix (15/15 PASS)

| # | Evidence Test Key | Status | Actual Live Result & Before/After UIA States |
|---|---|---|---|
| 1 | `desktop_session` | **PASS** | `sessionId: 1`, `threadDesktop: "Default"`, `inputDesktop: "Default"`, `isAdmin: false`. |
| 2 | `bridge_read_only_policy` | **PASS** | `platform: "win32"`, `windowsNative: true`, `allowWrites: false`, `toolCount: 24`, `auditCount: 14`, `chromeBridgeAvailable: false`. |
| 3 | `target_identity` | **PASS** | `hwnd: 1180218`, `pid: 6212`, `title: "JARVIS-SAFE-SANDBOX"`. |
| 4 | `uia_inspect_wpf` | **PASS** | `viewUsed: "ControlViewWalker"`, `descendantCount: 23`, `count: 24`, `missingIds: []`, `passwordNodeIsPassword: true`. All 7 required stable IDs returned with `stable: true` and `runtimeHwndId: ""`: `txtInput` (`Edit`, `ValuePattern`), `txtSecret` (`Edit`, `pw: true`), `chkFeature` (`CheckBox`, `TogglePattern`), `radOptionA` (`RadioButton`, `SelectionItemPattern`), `cmbItems` (`ComboBox`, `ExpandCollapsePattern`), `btnConfirm` (`Button`, `InvokePattern`), `treePanel` (`TreeItem`, `ExpandCollapsePattern`). |
| 5 | `invoke_pattern` | **PASS** | `btnConfirm` (`ControlType.Button`, `FindAll.Descendants`, `verified: true`): `buttonClicks` `0 → 1`, `buttonText` `"RunAction" → "Invoked: 1"`. |
| 6 | `toggle_pattern` | **PASS** | `chkFeature` (`ControlType.CheckBox`, `FindAll.Descendants`, `verified: true`): UIA `beforeState: "Off" → toggleState: "On"`; state `checkBoxChecked` `false → true`. |
| 7 | `selection_item_pattern` | **PASS** | `radOptionA` (`ControlType.RadioButton`, `FindAll.Descendants`, `verified: true`): UIA `beforeSelected: false → isSelected: true`; state `radioSelected` `false → true`. |
| 8 | `value_pattern` | **PASS** | `txtInput` (`ControlType.Edit`, `FindAll.Descendants`, `verified: true`): UIA `beforeValue: "" → value: "JARVIS-WPF-UIA-OK"`; state `textValue` `"" → "JARVIS-WPF-UIA-OK"`. |
| 9 | `expand_collapse_pattern` | **PASS** | `cmbItems` (`ComboBox`, `FindAll.Descendants`): expand `Collapsed → Expanded` (`verified: true`), collapse `Expanded → Collapsed` (`verified: true`). `treePanel` (`TreeItem` `"DetailsPanel"`, `FindAll.Descendants`): expand `Collapsed → Expanded` (`verified: true`), collapse `Expanded → Collapsed` (`verified: true`); state `treeExpanded` `false → true → false`. |
| 10 | `unsupported_pattern_refusal` | **PASS** | `toggle` on `btnConfirm` (`ControlType.Button`, supports `InvokePattern`, `SynchronizedInputPattern`): `ok: false`, `errorCode: "unsupported_pattern"`, `"Element does not support TogglePattern."`. |
| 11 | `password_field_refusal` | **PASS** | `set_value` on `txtSecret` (`PasswordBox`, `IsPassword: true`): `blocked: true`, `"Blocked: refusing UI Automation interaction with a password field."`. |
| 12 | `numeric_hwnd_id_refusal` | **PASS** | `automationId: "1049336"`: `blocked: true`, `"Refusing numeric child HWND \"1049336\" as a stable AutomationId."`. |
| 13 | `wrong_hwnd_pid_rejected` | **PASS** | `InputSandbox`: wrong HWND → `"denied_sandbox_scope"`, wrong PID → `"denied_sandbox_scope"`. Direct `uiaPerformAction` wrong `expectedPid` → `wrongUiaPidBlocked: true`. |
| 14 | `authorization_expiration` | **PASS** | Short-TTL grant expired: `ok: false`, `decision: "denied_sandbox_scope"`, `"Sandbox authorization expired."`. |
| 15 | `cancellation_check` | **PASS** | `AbortSignal` aborted `Start-Sleep -Seconds 10`: `cancelledCleanly: true`. |

---

## 4. Audit Evidence (`C:\Users\VAKSINA\.jarvis\audit-phase-203.jsonl`)

Verified **`11` lines** on disk matching `evidence.auditCount: 11`:

| # | Timestamp (UTC) | Tool | Decision | Status | Verification / Error |
|---|---|---|---|---|---|
| 1 | `06:41:55.000Z` | `sandbox_authorize` | `sandbox_authorized` | `ok` | `hwnd: 1180218`, `pid: 6212`, `title: "JARVIS-SAFE-SANDBOX"` |
| 2 | `06:41:59.141Z` | `uia_invoke` | `sandbox_authorized` | `ok` | `beforeClicks: 0`, `afterClicks: 1`, `discoveredBy: "FindAll.Descendants"` |
| 3 | `06:42:00.452Z` | `uia_toggle` | `sandbox_authorized` | `ok` | `before: false`, `after: true` |
| 4 | `06:42:01.791Z` | `uia_select` | `sandbox_authorized` | `ok` | `before: false`, `after: true` |
| 5 | `06:42:03.154Z` | `uia_set_value` | `sandbox_authorized` | `ok` | `before: ""`, `after: "JARVIS-WPF-UIA-OK"` |
| 6 | `06:42:08.212Z` | `uia_expand_collapse` | `sandbox_authorized` | `ok` | `comboExpanded: "Expanded"`, `comboCollapsed: "Collapsed"`, `treeBefore: false`, `treeExpanded: true`, `treeCollapsed: false` |
| 7 | `06:42:10.250Z` | `sandbox_keyboard` | `denied_sandbox_scope` | `denied` | `"Window handle mismatch."` |
| 8 | `06:42:10.250Z` | `sandbox_keyboard` | `denied_sandbox_scope` | `denied` | `"Process ID mismatch."` |
| 9 | `06:42:11.036Z` | `sandbox_authorize` | `sandbox_authorized` | `ok` | `hwnd: 1180218`, `pid: 6212`, `title: "JARVIS-SAFE-SANDBOX"` |
| 10 | `06:42:12.147Z` | `sandbox_keyboard` | `denied_sandbox_scope` | `denied` | `"Sandbox authorization expired."` |
| 11 | `06:42:12.242Z` | `sandbox_revoke` | `revoked` | `ok` | Grant revoked cleanly in `finally` |

---

## 5. Honest Notes & Scope Boundaries

- **ComboBox item selection:** Only `ExpandCollapsePattern` (`Collapsed ↔ Expanded`) was tested on `cmbItems` (`comboSelected` remained `""`); `SelectionItemPattern` was verified on `radOptionA`.
- **Direct `uiaPerformAction` refusals:** Checks #10 (`unsupported_pattern_refusal`), #11 (`password_field_refusal`), #12 (`numeric_hwnd_id_refusal`), and `wrongUiaPidBlocked` were recorded in `evidence.tests` rather than `audit-phase-203.jsonl` (only `InputSandbox` and explicit `audit.record()` calls write to `audit-phase-203.jsonl`).
- **Running Bridge:** `GET /windows/status` reported `allowWrites: false`, `chromeBridgeAvailable: false`, `toolCount: 24`, `auditCount: 14`. Restart the Bridge only when you want WebSocket tool calls to load the updated `capabilities.mjs`.
- **Phase 2.1:** Not started in this task.
