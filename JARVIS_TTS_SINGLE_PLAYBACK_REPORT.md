# JARVIS Phase 2.2 — Single Audio Playback Manager Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Automated & Build) — Physical Ear Test Pending Owner Confirmation**
- **Observed Bug:** Owner heard **two different voices speaking different information simultaneously**.

## 1. Root Causes Confirmed
1. **`src/App.tsx`:** `onWake('')` started `const greeting = createSpeaker(); greeting.say(attention())` **without cancelling it** before `respond()` started a second `const spk = createSpeaker()`.
2. **`src/lib/tts.ts`:** No global singleton playback manager existed. Every `createSpeaker()` instance maintained private `currentAudio`, `currentFetchAbort`, `queue`, and `nativeInFlight` state — allowing two active `<audio>` elements, two pending fetches, or `<audio>` + `speechSynthesis` to play simultaneously.
3. **Label mismatch:** `currentVoiceName()` returned `'ElevenLabs'` instead of `'gapiring-edge-v2 (m1)'`, making voice source diagnostics misleading.
4. **Hidden English fallback:** Previously fixed in Phase 2.2 — Uzbek sessions refuse fallback to English browser `speechSynthesis`.

## 2. Changes Made
- **`src/lib/tts.ts` — Centralized Singleton `AudioPlaybackManager`:**
  - Unique `playbackId`, `taskId`, and `messageId` tracked on `window.__tts`.
  - Registering any new speaker **immediately cancels** the prior global active speaker (`activeSpeakerCancel`, `pause()`, `src = ''`, clears listeners, `abort()` fetch, `speechSynthesis.cancel()` + `resume()`).
  - Stale callbacks (`playbackId !== diag.activePlaybackId`) are ignored completely.
  - Duplicate `messageId` suppression (`claimMessageId()` bounded LRU set, `duplicateSuppressed` counter).
  - `enqueue()` strips pending `kind: 'filler'` items when real `kind: 'response'` text arrives so filler and answer cannot pile up.
  - Exported `stopAllSpeaking()`.
  - Accurate `currentVoiceName()` / `diag.voice` (`gapiring-edge-v2 (m1)`).
- **`src/App.tsx`:**
  - `silence()` calls `stopAllSpeaking()` globally.
  - Both `onWake()` and `respond()` call `silence()` before creating a new speaker with explicit `taskId` and `messageId`.
  - Wired `onStopSpeaking={silence}` into `<Hud />`.
- **`src/ui/Hud.tsx`:** Added visible **`■ TO'XTA`** stop-speaking button when `phase === 'speaking' || phase === 'waking'`. Also hid `<Suggestions />` while `error` is visible so the error banner no longer overlaps rotating suggestions.

## 3. Verification
- Static invariants test (`test/phase-22-voice-quality.test.mjs`): **PASS** (`activeSpeakerCancel`, `claimMessageId`, `stopAllSpeaking`, `gapiring-edge-v2 (m1)`, English fallback blocked, `onStopSpeaking={silence}`, `messageId: turnId`).
- Live concurrent `GapiringEdgeTts` worker test: two simultaneous `Promise.all([synthesizeWav(...), synthesizeWav(...)])` calls executed strictly serialized using **`spawnCount === 1`** (single worker, zero duplicate spawns or crashes).
- `npm.cmd run build`: **PASS (`1.89s`)**.
- Real-world physical speaker check (single voice audible, no overlap): **NEEDS REAL-WORLD TEST**.
