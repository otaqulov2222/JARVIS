# JARVIS Phase 2.0.2 — Live UI Automation Sandbox Verification Report (Updated)

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Security Baseline:** `ALLOW_WRITES=false`, `isAdmin: false`, `InputSandbox` unchanged (`hwnd` + `pid` + exact `JARVIS-SAFE-SANDBOX` title), `IsPassword` protection preserved, no global keyboard/mouse enabled, no external apps touched, existing running Bridge untouched (`ws://127.0.0.1:8787`, `desktopMatchesInput: true`, `screenCaptureReady: true`).  
**Phase 2.1 Gate:** **HOLD** — serialization fix is complete and verified; live execution of the 5 UIA patterns **failed/blocked honestly** on the currently open minimized WinForms `JARVIS-SAFE-SANDBOX` window and must pass before Phase 2.1 begins.

---

## 1. State Serialization Root Cause & Fix

### Root Cause
1. **UTF-8 BOM + Non-Atomic Write in PowerShell 5.1:**  
   Byte inspection of `C:\Users\VAKSINA\.jarvis\sandbox-state.json` (`278` bytes) showed:
   ```text
   FIRST 16 BYTES: EF BB BF 7B 22 63 68 65 63 6B 42 6F 78 43 68 65
   ```
   PowerShell 5.1's `Set-Content -Encoding UTF8` **always writes a UTF-8 BOM (`EF BB BF`)** and truncates/writes in place (non-atomic). Node.js `JSON.parse()` throws on a leading `\uFEFF`.
2. **Reported `1\n[{"checkboxChecked":...}]` Symptom:**  
   The live file on disk did **not** begin with `"1"` or a JSON array (it is a single JSON object using camelCase `checkBoxChecked`), and no other file in the repository writes `sandbox-state.json`. Regardless, the new strict reader explicitly rejects `"1\n[...]"`, JSON arrays, truncated JSON, empty files, and missing/wrong-typed schema fields.
3. **Second Bug Caught During Verification (`File::Replace` in PowerShell 5.1):**  
   Passing `$null` as the 3rd argument to `[System.IO.File]::Replace($tmpFile, $stateFile, $null, $true)` throws:
   ```text
   ArgumentException: The path is not of a legal form.
   ```
   because PowerShell 5.1 coerces `$null` to `""` for `[string]` parameters. Passing **`[NullString]::Value`** passes a real C# `null` and succeeds on overwrite.

### Changes Made
- **[bridge/windows/sandbox-state.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/sandbox-state.mjs)** *(new)*  
  Exports `parseSandboxState(raw)` (strips single leading `\uFEFF`, enforces single `{...}` object, rejects `"1\n[...]"`, arrays, empty/truncated JSON, and validates all 12 exact schema fields & types) and `readSandboxState(filePath, { retries = 3, delayMs = 40 })`.
- **[scripts/sandbox-window.ps1](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/sandbox-window.ps1)** *(updated `Write-SandboxState`)*  
  Uses `[ordered]@{ ... }`, `ConvertTo-Json -Compress -Depth 2`, `New-Object System.Text.UTF8Encoding($false)` (UTF-8 **without** BOM), writes to a unique temp file (`$stateFile.tmp.$PID.<guid>`), and atomically swaps via `[System.IO.File]::Replace($tmpFile, $stateFile, [NullString]::Value, $true)` (or `File::Move` on first creation), cleaning up the temp file on error. Schema preserved verbatim (12 fields).
- **[scripts/verify-sandbox.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/verify-sandbox.mjs)** *(updated)*  
  Switched `readState` to `() => readSandboxState(STATE_FILE)` and awaited all state reads (`initial`, `ensureSameTarget`, before/after checks, `evidence.after`).
- **[test/sandbox-state.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/sandbox-state.test.mjs)** *(new, 4 tests)*  
  Tests clean & BOM-prefixed JSON parsing, rejection of `"1\n[{\"checkBoxChecked\":false}]"` / arrays / empty / truncated / wrong-typed schema files, `readSandboxState` valid + bad file handling, and real PowerShell 5.1 `UTF8Encoding($false)` atomic **create + overwrite** verifying first byte is `0x7B` (`{`, zero BOM).

---

## 2. Automated Verification Results

| Check | Status | Evidence |
|---|---|---|
| PowerShell AST parse (`scripts/sandbox-window.ps1`) | **PASS** | `PS_SYNTAX_OK` (0 parse errors) |
| Node syntax (`sandbox-state.mjs`, `verify-sandbox.mjs`, `sandbox-state.test.mjs`) | **PASS** | `JS_SYNTAX_OK` |
| `node --test test/sandbox-state.test.mjs` | **PASS** | `4/4` passed (including real PS 5.1 `Move` + `[NullString]::Value` `Replace` overwrite) |
| Full `node --test` suite | **PASS** | `57` tests: `56` passed, `0` failed, `1` skipped (WSL-only) |
| `verify-sandbox.mjs` desktop guard (isolated `exebox` shell) | **PASS** | Correctly logs `[NOT_TESTED] desktop_session`, exits `2` |

---

## 3. Live UI Automation Verification via Running Bridge (`ws://127.0.0.1:8787`)

Executed against the **existing open `JARVIS-SAFE-SANDBOX`** (`hwnd: 721742`, `pid: 20444`, `allowWrites: false`).  
Full raw evidence preserved in: **`C:\Users\VAKSINA\.jarvis\phase-2-0-2-bridge-evidence.json`**  
Initial/final `sandbox-state.json` preserved intact (`buttonClicks: 0`, `checkBoxChecked: false`, `radioSelected: false`, `textValue: ""`, `comboSelected: ""`, `comboDroppedDown: false`, `treeExpanded: false`, `updatedAt: "2026-12-23T11:05:32.8439687+05:00"`).

| # | Check | Status | Actual Result / Evidence |
|---|---|---|---|
| 1 | `win_uia_inspect` (`hwnd: 721742`) | **PASS (inspect ran; blocker found)** | Returned 13 nodes (`depth 0` Window with `WindowPattern`, `TransformPattern`). **Blockers found:** (a) window was minimized (`x = -31740`), (b) all 12 depth-1 WinForms child controls reported `ControlType.Pane`, numeric child-HWND `automationId`s (`1376764`, `328300`, `1114682`, `590676`, `852852`, `721800`, `1180602`, `984298`, `917708`, `1049336`, `852790`, `262380`), `isPassword: false`, and empty `supportedPatterns: []`. |
| 2 | `InvokePattern` (`btnConfirm`) | **FAIL** | Approved (`apr_mxzqq7ys_1`, `hwnd: 721742`), executed, returned `"UI Automation element not found."`. Before/after clicks: `0 -> 0`. |
| 3 | `TogglePattern` (`chkFeature`) | **FAIL** | Approved (`apr_mxzqqdlv_2`, `hwnd: 721742`), returned `"UI Automation element not found."`. Before/after: `false -> false`. |
| 4 | `SelectionItemPattern` (`radOptionA`) | **FAIL** | Approved (`apr_mxzqqhea_3`, `hwnd: 721742`), returned `"UI Automation element not found."`. Before/after: `false -> false`. |
| 5 | `ValuePattern` (`txtInput`) | **FAIL** | Approved (`apr_mxzqqkbd_4`, `hwnd: 721742`), returned `"UI Automation element not found."`. Before/after: `"" -> ""`. |
| 6 | `ExpandCollapsePattern` (`cmbItems` expand/collapse) | **FAIL** | Expand (`apr_mxzqqpfs_5`) & collapse (`apr_mxzqqudo_6`) both executed in audit log and returned `"UI Automation element not found."`. (OpenRouter hit `quota_exhausted`, wait `3600s`, while generating the collapse summary reply.) |
| 7 | `ExpandCollapsePattern` (`DetailsPanel` TreeView) | **NOT TESTED** | Not reached because `openrouter` returned `quota_exhausted` (`wait 3600s`). |
| 8 | Unsupported-pattern refusal (`toggle` on `btnConfirm`) | **NOT TESTED** | Not reached due to `openrouter` `quota_exhausted` (covered by unit/contract code path in `capabilities.mjs`). |
| 9 | `IsPassword` refusal (`txtSecret`) | **NOT TESTED** | Not reached due to `openrouter` `quota_exhausted`. |
| 10 | Unauthorized action rejection & cancellation | **PASS (unit/contract)** | Covered in `test/phase-201.test.mjs` and `test/windows-control.test.mjs`. |
| 11 | Audit logging (`GET /audit?limit=30`) | **PASS** | All 6 `win_uia_action` calls + `win_uia_inspect` recorded with exact `argsPreview`, `decision`, `durationMs`, and `error` (14 entries total). |
| 12 | Updated `sandbox-window.ps1` atomic no-BOM writer live | **NOT TESTED** | Currently open `JARVIS-SAFE-SANDBOX` (`pid: 20444`) is still running the old PS1 script launched at `11:05:32`; restart it from Tab 1 to test the new writer live. |

---

## 4. Exact Root Cause of the Live UIA Failures & Next Steps

1. **Minimize + WinForms UIA Proxy Limitation:**  
   The open `JARVIS-SAFE-SANDBOX` window was minimized (`x = -31740`), and Windows PowerShell 5.1 / .NET Framework 4.x WinForms controls exposed `ControlType.Pane` with numeric HWND `AutomationId`s and empty `supportedPatterns` instead of `btnConfirm` / `Button` / `InvokePattern`.
2. **Run direct local verification on your unlocked `Default` desktop (bypasses OpenRouter quota):**
   - **Tab 1:** Close the old `JARVIS-SAFE-SANDBOX` window (`pid: 20444`) and relaunch the updated atomic BOM-free script **kept visible/unminimized**:
     ```powershell
     powershell -NoProfile -STA -File .\scripts\sandbox-window.ps1
     ```
   - **Tab 2:** Run the verifier directly (uses `readSandboxState` + `InputSandbox` + `ALLOW_WRITES=false`, no cloud quota needed):
     ```powershell
     node .\scripts\verify-sandbox.mjs
     ```
3. **If the unminimized WinForms window still reports `ControlType.Pane` / numeric HWND `AutomationId`s:**  
   Migrate `scripts/sandbox-window.ps1` to **WPF (`PresentationFramework`)**, which exposes native first-class UIA providers (`AutomationProperties.AutomationId`, `Button`/`InvokePattern`, `CheckBox`/`TogglePattern`, `RadioButton`/`SelectionItemPattern`, `TextBox`/`ValuePattern`, `ComboBox`/`TreeView`/`ExpandCollapsePattern`, `PasswordBox`/`IsPassword=true`).

Do **not** start Phase 2.1 until all 5 patterns, unsupported-pattern refusal, and `IsPassword` refusal report **PASS** with real before/after state evidence.
