# JARVIS Phase 2.2.7 — Microphone Lifecycle Hardening Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Code, Unit Contracts & Live State Latch)** — Owner physical stress test pending
- **Root Cause Fixed:** Previously, `VoiceSessionController` lacked a `manualStopLatch` and monotonic `sessionGen` generation token, so late-resolving `getMic()` / `startAnalyser()` / `onStartVoiceLoop()` promises or post-stop async voice callbacks could leave tracks live or flip UI state back to `LISTENING` after the owner pressed OFF.

## 1. Hardening Implemented (`src/lib/voice-session-controller.ts` & `src/App.tsx`)
- **`manualStopLatch = true` at startup:** Microphone stays **latched OFF** until an explicit owner ON click (`startSession()` / `toggleSession()`).
- **Monotonic `sessionGen` token:** Incremented on every `startSession()` and `stopSession()`.
- **Immediate absolute `stopSession()`:** Can interrupt even while `startSession()` is awaiting `getUserMedia()` (`busyTransition === true`):
  1. Sets `manualStopLatch = true` and increments `sessionGen`.
  2. Clears `sessionActive` and aborts `pendingStartAbort`.
  3. Stops voice loop, cancels active work/STT/AI/TTS, calls `releaseMic()` (stops ALL `MediaStreamTrack`s & closes `AudioContext`).
  4. Transitions to `IDLE`, status `"Mikrofon o‘chirildi"`.
- **Late async guard:** After EVERY `await` (`getMic`, `startAnalyser`, `refreshDevices`, `onStartVoiceLoop`), `if (aborted()) { releaseMic(); return false }`.
- **Callback generation guard:** Every voice callback in `src/App.tsx` checks `gen !== voiceSession.getSessionGen() || voiceSession.isManualStopLatched()`.
- **Diagnostics visibility:** `src/ui/Diagnostics.tsx` now displays **`manual OFF latch`** (`YOPILGAN (OFF)` / `OCHIQ (ON)`) and **`faol treklar`** (`activeTrackCount`).

## 2. Verification
- `test/phase-227.test.mjs`: **PASS** (asserts `manualStopLatch`, `sessionGen`, late-resolution `releaseMic()`, `expectedGen` guard, and Diagnostics rows).
- `test/phase-226-mic-session.test.mjs`: **PASS**.
- `npm.cmd run build`: **PASS (`1.77 s`)**.
