# JARVIS Phase 2.0.2 — UTF-8 BOM JSON Serialization Fix Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Confirmed Root Cause:** `C:\Users\VAKSINA\.jarvis\sandbox-state.json` (`278` bytes) started with UTF-8 BOM bytes `EF BB BF` (`U+FEFF`) written by PowerShell 5.1's `Set-Content -Encoding UTF8`. Node.js `JSON.parse()` rejects a leading `U+FEFF`.  
**Security Baseline:** `ALLOW_WRITES=false`, `InputSandbox` preserved, exact `HWND`/`PID`/`JARVIS-SAFE-SANDBOX` validation preserved, `IsPassword` refusal preserved, no security policies weakened.

---

## 1. Changes Implemented

| File | Change |
|---|---|
| [scripts/sandbox-window.ps1](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/sandbox-window.ps1) | Updated `Write-SandboxState` to write UTF-8 **without** BOM using `New-Object System.Text.UTF8Encoding($false)` and `[System.IO.File]::WriteAllText($tmpFile, $json, $utf8NoBom)` to a unique temp file (`$stateFile.tmp.$PID.<guid>`), then atomically swap via `[System.IO.File]::Replace($tmpFile, $stateFile, [NullString]::Value, $true)` (or `File::Move` when creating the file). Preserved the exact 12-field schema (`title`, `pid`, `hwnd`, `buttonClicks`, `buttonText`, `checkBoxChecked`, `radioSelected`, `textValue`, `comboSelected`, `comboDroppedDown`, `treeExpanded`, `updatedAt`). |
| [scripts/verify-sandbox.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/verify-sandbox.mjs) | Made `readState()` BOM-tolerant by delegating to `readSandboxState(STATE_FILE)` and awaiting every state read. |
| [bridge/windows/sandbox-state.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/sandbox-state.mjs) | Reads UTF-8 content, removes **exactly one** leading `U+FEFF` (`raw.startsWith('\uFEFF') ? raw.slice(1) : raw`), trims only ASCII whitespace (so a stray second `U+FEFF` is not silently swallowed by `String.prototype.trim()`), parses JSON, validates the exact 12-field schema, and reports the **file path**, `bom` flag, and preview snippet on parse/schema/missing-file errors. |
| [test/sandbox-state.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/sandbox-state.test.mjs) | Added automated tests for: valid JSON without BOM, valid JSON with single leading BOM, double-BOM rejection, non-leading BOM rejection, malformed/prefixed/array/incomplete JSON (including `1\n[{"checkboxChecked":false}]`), missing state file (`ENOENT` with file path), and real PowerShell 5.1 atomic create + overwrite verifying first byte `0x7B` (no BOM) and zero leftover `.tmp.*` files. |

### Additional PowerShell 5.1 Bugs Caught & Fixed
1. `[System.IO.File]::Replace($tmp, $dst, $null, $true)` throws `ArgumentException: "The path is not of a legal form."` in PowerShell 5.1 because `$null` is coerced to `""` for `[string]` parameters. Fixed by using **`[NullString]::Value`**.
2. JavaScript's `String.prototype.trim()` strips `U+FEFF` as whitespace, which previously let a double BOM pass silently. Fixed by trimming only ASCII whitespace (`[ \t\r\n]`) after stripping at most one leading `U+FEFF`.

---

## 2. Test & Build Verification

| Check | Status | Evidence |
|---|---|---|
| PowerShell AST parse (`scripts/sandbox-window.ps1`) | **PASS** | `PS_SYNTAX_OK` (0 parse errors) |
| Node syntax (`sandbox-state.mjs`, `verify-sandbox.mjs`, `sandbox-state.test.mjs`) | **PASS** | `JS_SYNTAX_OK` |
| `node --test` (full suite) | **PASS** | `57` tests: **`56` passed, `0` failed, `1` skipped** (WSL-only), `duration_ms: 17347.4` |
| `npm.cmd run build` (`tsc -b && vite build`) | **PASS** | `✓ built in 2.03s` (615 modules transformed) |
| Atomic write verification (PS 5.1 `Move` + `[NullString]::Value` `Replace`) | **PASS** | First byte `0x7B` (`{`, no `0xEF` BOM), `buttonClicks: 1` after overwrite, directory contains only `sandbox-state.json` (no leftover `.tmp.*`) |

---

## 3. UI Automation Status (Unfabricated)

No UI Automation pass results are fabricated. Live verification against the previously open `JARVIS-SAFE-SANDBOX` window (`hwnd: 721742`, `pid: 20444`, still running the pre-fix PS1 script) remains documented in [JARVIS_PHASE_2_0_2_REPORT.md](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/JARVIS_PHASE_2_0_2_REPORT.md):
- `win_uia_inspect` executed (`13` nodes), revealing the window was minimized (`x = -31740`) and WinForms children exposed `ControlType.Pane` with numeric HWND `automationId`s and empty `supportedPatterns: []`.
- All 5 UIA pattern actions (`invoke`, `toggle`, `select`, `set_value`, `expand`/`collapse`) returned `"UI Automation element not found."`.
- **Next step on your unlocked `Default` desktop:** close the old `pid: 20444` window, relaunch `powershell -NoProfile -STA -File .\scripts\sandbox-window.ps1` kept visible (unminimized), and run `node .\scripts\verify-sandbox.mjs`.
