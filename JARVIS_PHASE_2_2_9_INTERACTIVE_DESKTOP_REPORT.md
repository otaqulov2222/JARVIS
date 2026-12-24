# JARVIS Phase 2.2.9 — Interactive Windows Desktop Attachment & Application Acceptance Report

**Date:** 2026-12-24  
**Overall Status:** **`LIVE VERIFIED — 7/7 PASS`**  
**Evidence File:** `C:\Users\VAKSINA\.jarvis\phase-2-2-9-evidence.json` (`2026-12-24T06:33:31.875Z`, `5108` bytes)  
**Security & Storage Posture:** `C:` only (`90.66 GB` free), `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `FREE_ONLY=true`, zero new downloads, zero sandbox bypasses.

---

## 1. Live Interactive Bridge Context (`Default` Desktop Attached)

The owner started the Bridge from a normal unlocked Windows PowerShell window via [scripts/start-bridge-interactive.ps1](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/start-bridge-interactive.ps1), cleanly replacing the previous `exebox` Bridge (`PID 28808` / `task-1399`) while preserving Vite (`PID 13420`) and unrelated processes.

### Live `GET http://127.0.0.1:8787/windows/diagnostics` Proof

```json
{
  "screenCaptureReady": true,
  "isAdmin": false,
  "logonUiRunning": false,
  "userInteractive": true,
  "windowsGraphicsCaptureTypeAvailable": true,
  "windowStation": "WinSta0",
  "processSessionId": 2,
  "inputDesktop": "Default",
  "desktopMatchesInput": true,
  "diagnostic": "Interactive desktop attached and ready.",
  "foregroundHwnd": 132398,
  "threadDesktop": "Default"
}
```

| Field | Before (Agent `exebox`) | After (Owner PowerShell) |
|---|---|---|
| `threadDesktop` | `exebox-HDRBMKQXCCGRP24G66VDR4KULX` | **`Default`** |
| `inputDesktop` | `Default` | **`Default`** |
| `desktopMatchesInput` | `false` | **`true`** |
| `screenCaptureReady` | `false` | **`true`** |
| `foregroundHwnd` | `0` | **`132398`** |
| `isAdmin` | `false` | **`false`** |

---

## 2. Live 7-Application Acceptance Results (`7/7 PASS`)

Discovered apps count: **`92`** (strictly `C:\` verified records). Every T1 app ran with **`prompts: 0`**, **`decision: "standing_t1_approved"`**, **`desktopMatchesInput: true`**, **`windowVisible: true`**, **`state: "verified"`**, **`verified: true`**.

| App | Tier | Action | Already Running | PID | HWND | Window Title | Prompts | Result |
|---|---|---|---|---:|---:|---|---:|---|
| `telegram` | `T1` | `launched` | `false` | `27680` | `526064` | `Telegram` | `0` | **`PASS`** |
| `cursor` | `T1` | `launched` | `false` | `28440` | `395068` | `Grok Build 3.36.4` | `0` | **`PASS`** |
| `antigravity` | `T1` | `focused_existing` | `true` | `22520` | `132398` | `Project Analysis And Exec...` | `0` | **`PASS`** |
| `chrome` | `T1` | `focused_existing` | `true` | `20404` | `66976` | `Hol-ahvol so‘rash - Google Chrome` | `0` | **`PASS`** |
| `edge` | `T1` | `launched` | `false` | `14972` | `1771384` | `Без имени и еще 1 страница — Профиль 1: Microsoft? Edge` | `0` | **`PASS`** |
| `word` | `T1` | `launched` | `false` | `24948` | `67524` | `""` *(initial startup frame)* | `0` | **`PASS`** |
| `excel` | `T1` | `launched` | `false` | `13088` | `67896` | `Открытие - Microsoft Excel` | `0` | **`PASS`** |

**Summary:** `total: 7`, **`passed: 7`**, **`failed: 0`**.

---

## 3. Regression & Build Results

- **`brain-protocol.test.mjs` root-cause fix:** Updated [bridge/ai/provider-config.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/provider-config.mjs#L48) (`Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== undefined`) so explicit empty-string env overrides are respected instead of overwritten by `.env`. Backup saved at `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-9\`.
- **`node --test`:** **`111 PASS, 0 FAIL, 1 SKIP`** (`exit 0`, `21.2s`). Includes `test/brain-protocol.test.mjs` (`real bridge /health` **`PASS`**) and `test/phase-228.test.mjs` (**`6/6 PASS`**). `1 SKIP`: WSL pipe test.
- **`npm.cmd run build`:** **`PASS (1.77s)`** (`tsc -b && vite build`).

---

## 4. Remaining Limitations (Honest Scope)

- `word` returned an empty `windowTitle` (`""`) on its initial startup frame, though its visible `HWND 67524` and `PID 24948` were verified.
- **Audio Hardware / Office Noise (from Phase 2.2.8):** Realtek ALC897 analog jack remains `HARDWARE LIMITED` (no microphone array/beamforming).
- **Owner Voice Profile (from Phase 2.2.8):** `NEEDS OWNER ENROLLMENT` (awaits separate approval to download a local neural speaker-embedding model).
- **Real Human Uzbek Speech Benchmark:** `0` human recordings collected yet in `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\`.
- Browser Agent and Remote Control were **NOT** started.
