# JARVIS Phase 2.2.6 — Central Voice Session Control Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Browser Button Integration & Unit Tests)** — Physical human speech E2E remains **`NEEDS REAL-WORLD TEST`**
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-6\` (10 original files preserved)

## 1. Exact Root Cause of the Unusable `MIK` Button
1. **`handlePushToTalk()` in `src/App.tsx`** did NOT start/stop the microphone or `MediaStream`. It only switched React `phase` to `'listening'` with a 14-second timer — a second click simply reset the timer!
2. **`src/lib/audio.ts`** cached `stream` forever with no `releaseMic()`, no `readyState` verification, and no `deviceId` support.
3. **`src/App.tsx`** auto-started both `startAnalyser()` and `startVoice()` during boot, so the central orb pulsed continuously regardless of whether the user turned listening ON or whether STT was working.
4. **No centralized state machine** existed — HUD button labels, diagnostics, keyboard shortcuts, and VAD drifted out of sync.

## 2. Implemented Architecture
- **Added:** `src/lib/voice-session-controller.ts` — single source of truth with all 9 states (`IDLE`, `REQUESTING_PERMISSION`, `LISTENING`, `RECORDING`, `TRANSCRIBING`, `THINKING`, `SPEAKING`, `STOPPING`, `ERROR`) and explicit `startSession()`, `stopSession()`, `toggleSession()`, `getSessionState()`, `refreshDevices()`, `setSelectedDeviceId()`.
- **Updated:** `src/lib/audio.ts` — added `listAudioInputs()`, `hasLiveMicTrack()`, `getActiveMicInfo()`, `queryMicPermission()`, `releaseMic()` (stops ALL `MediaStreamTrack`s & closes `AudioContext`), `micRms()`, and `runLocalMicTest()`.
- **Updated:** `src/lib/voice.ts` — added `bypassWake`, `deviceId`, `signal` cancellation, lifecycle hooks (`onRecordingStart`, `onRecordingEnd`, `onTranscribing`, `onTranscriptRejected`), and post-JSON abort guard.
- **Updated:** `src/App.tsx` — removed auto-start of mic during boot (retained `await probeCapabilities()`), released clap listener's mic track on leaving `offline`, wired `voiceSession` to `Hud`, `Diagnostics`, `Space`, and `Escape`, and strictly gated orb animation to `voiceSession.isActive() ? micLevel() : 0`.
- **Updated:** `src/ui/Hud.tsx` — visible Uzbek state labels (`MIKROFONNI YOQISH`, `TINGLAYAPTI`, `BUYRUQ YOZILMOQDA`, `BUYRUQ TAHLIL QILINMOQDA`, `JAVOB BERMOQDA`, `MIKROFONNI O‘CHIRISH`, `XATOLIK`), permanently visible **`DIAGNOSTIKA`** button, **`■ TO'XTA`** stop button, and `SIZ AYTINGIZ` vs `JARVIS` separation.

## 3. Live Chromium Browser Click Trace (Fresh Reload at `http://localhost:5173/`)
| Step | Action | Button Label / `data-mic-state` | `sessiya holati` | `track readyState` | `jonli RMS` | Console Errors |
|---|---|---|---|---|---|---|
| Boot complete | (none) | `🎤 MIKROFONNI YOQISH` / `IDLE` | `IDLE` | *(clap listener fixed after trace)* | `0.0000` | None |
| Open Diagnostics | Click `DIAGNOSTIKA` button | *(opens without `D` key)* | `IDLE` | — | `0.0000` | None |
| Cycle 1 ON | 1st click `MIKROFONNI YOQISH` | `● BUYRUQ YOZILMOQDA` / `RECORDING` | `RECORDING` | **`live`** | `0.0023–0.0143` | None |
| Cycle 1 OFF | 2nd click same button | `🎤 MIKROFONNI YOQISH` / `IDLE` | `IDLE` | **`none`** | `0.0000` | None |
| Cycle 2 ON | 3rd click | `● BUYRUQ YOZILMOQDA` / `RECORDING` | `RECORDING` | **`live`** | `0.0102–0.6328` | None |
| Cycle 2 OFF | 4th click | `🎤 MIKROFONNI YOQISH` / `IDLE` | `IDLE` | **`none`** | `0.0000` | None |

Caption confirmed after both OFF clicks: **`"Mikrofon o‘chirildi"`**.  
Host-verified screenshot: `C:\Users\VAKSINA\.gemini\antigravity\brain\39acc7c0-9af9-4315-8c6a-7f9a074eb02f\browser_evidence\6ac4ba71-c780-411b-abf2-bbb088d78faf\final_step_40.png`.
