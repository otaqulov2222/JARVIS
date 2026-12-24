# JARVIS Phase 2.2.7 — Universal Installed Application Registry Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Live Discovery & Real Telegram Launch Observed)**
- **Storage Policy:** Strictly `C:\` ONLY (`D:\` and `E:\` NEVER inspected)

## 1. Architecture Added
- **Added:** [bridge/windows/app-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/app-registry.mjs) (`InstalledAppRegistry`, `defaultAppRegistry`).
- Discovers legitimate installed Windows desktop apps from:
  - Start Menu `.lnk` shortcuts (`%APPDATA%` + `%PROGRAMDATA%`)
  - `HKCU` & `HKLM` `App Paths` registry keys
  - Core Windows utilities (`notepad.exe`, `calc.exe`, `explorer.exe`)
- Filters out uninstallers, updaters, crash handlers, setups, and non-`C:` paths.
- Stores structured records: `id`, `displayName`, `aliases`, `exePath`, `launchArgsSchema`, `installSource`, `processMatch`, `windowMatch`, `riskTier` (`T1`/`T2`/`T3`), `sensitiveActionsTier`, `capabilities`, `verificationMethod`.
- Refuses arbitrary/unregistered executable paths cleanly.
- **Integrated into [bridge/ai/tool-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs):**
  - `win_discover_apps` (read-only)
  - `win_launch_app` (resolves via `defaultAppRegistry`, verifies actual process + window)
  - `open_approved_app` (no longer locked to a 5-item enum; supports Telegram, Antigravity, Cursor, Office, etc.)

## 2. Live Windows Discovery Proof (`92` Installed `C:\` Applications Found)
| ID | Display Name | Verified `C:\` Executable | Launch Tier |
|---|---|---|---|
| `telegram` | Telegram Desktop | `C:\Users\VAKSINA\AppData\Roaming\Telegram Desktop\Telegram.exe` | `T1` (`T3` for sending messages) |
| `antigravity` | Antigravity | `C:\Users\VAKSINA\AppData\Local\Programs\antigravity\Antigravity.exe` | `T1` |
| `cursor` | Cursor | `C:\Users\VAKSINA\AppData\Local\Programs\cursor\Cursor.exe` | `T1` |
| `chrome` | Google Chrome | `C:\Program Files\Google\Chrome\Application\chrome.exe` | `T1` |
| `edge` | Microsoft Edge | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | `T1` |
| `excel` | Microsoft Excel | `C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE` | `T1` |
| `word` | Microsoft Word | `C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE` | `T1` |
| `powershell` | Windows PowerShell | `C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe` | **`T3`** *(explicit approval required)* |

## 3. Real Live Telegram Launch & Window Proof
```json
{
  "appId": "telegram",
  "displayName": "Telegram Desktop",
  "exePath": "C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe",
  "riskTier": "T1",
  "pid": 5192,
  "hwnd": 67218,
  "processSeen": true,
  "windowVisible": true,
  "processName": "Telegram",
  "launched": true,
  "verified": true,
  "state": "verified"
}
```
*Note:* `windowTitle` was `""` (Telegram Desktop uses a custom Qt frame/tray window), while `processSeen: true`, `windowVisible: true`, `pid: 5192`, `hwnd: 67218` were confirmed live. No messages were sent and `ALLOW_WRITES=false` stayed active.

## 4. Minor Polish Note
- PowerShell Start Menu scan matched x86 (`SysWOW64`) before x64 (`System32`); prioritizing `System32` over `SysWOW64` is a simple future refinement.
