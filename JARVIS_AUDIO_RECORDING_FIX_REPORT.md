# JARVIS Phase 2.2 — Audio Recording Duration Fix Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Automated & Code) — Real-World Tab-Focus Test Pending Owner Confirmation**
- **Observed Bug:** `Yozuv davomiyligi (32.6s) maksimal 30s chegaradan oshdi` (`Recording duration (32.6s) exceeds 30s limit`)

## 1. Root Cause
- In `src/lib/vad.ts`, the VAD loop and `runFor >= MAX_MS` check executed **exclusively inside `requestAnimationFrame(tick)`**.
- When the browser tab is unfocused, minimized, obscured by another window (e.g., Diagnostics/IDE), or temporarily stalled, Chromium pauses/throttles `requestAnimationFrame`.
- `MediaRecorder` operates independently on the media thread, so it kept recording continuously until the tab regained focus at **32.6 seconds** — bypassing the old `MAX_MS = 20000` check and overflowing `MAX_AUDIO_DURATION_SEC = 30` in `src/lib/wav-encoder.ts`.

## 2. Changes Made
- **`src/lib/vad.ts`:**
  - Lowered per-command hard wall-clock cap to **`MAX_COMMAND_MS = 18000` (`18s`)** — safely under the `30s` WAV decoder ceiling.
  - Started a real wall-clock **`hardCapTimer = setTimeout(..., MAX_MS)`** inside `startRecorder()` (uses `Date.now()`, unaffected by `rAF` pauses!).
  - Added **`fallbackTimer = setInterval(processFrame, 250)`** so energy-based silence stop (`SILENCE_MS = 900`) and hard cap keep firing even if `requestAnimationFrame` is paused.
  - Added **`onDurationLimit(ms)`** callback so the UI displays a clear Uzbek notice instead of failing silently or truncating.
  - Guaranteed full cleanup on `stop()` (`clearHardCap`, `clearInterval`, `cancelAnimationFrame`, `discardRecorder`, `source.disconnect()`, `ctx.close()`).
- **`src/lib/wav-encoder.ts`:** Localized the `30s` safety-ceiling error to clear Uzbek (`Yozuv davomiyligi (...) maksimal 30s chegaradan oshdi — qisqaroq buyruq ayting.`). Never silently truncates audio.
- **`src/lib/voice.ts`:** Wired `onDurationLimit` to record `stage: 'duration_limit'` and display an Uzbek message in `command` mode.

## 3. Verification
- Static contract test (`test/phase-22-voice-quality.test.mjs`): **PASS** (`MAX_COMMAND_MS = 18000`, `hardCapTimer = setTimeout`, `fallbackTimer = setInterval`, `onDurationLimit`).
- `npm.cmd run build` (`tsc -b && vite build`): **PASS (`1.89s`)**.
- Real-world background-tab recording stop: **NEEDS REAL-WORLD TEST** during owner's next browser session.
