# JARVIS Phase 2.2.7 — Central TTS Provider & Playback Report

- **Date:** 2026-12-24
- **Status:** **VERIFIED (Local Gapiring Edge v2 Default + Single Playback Manager)**; **ElevenLabs Key `401 missing_permissions` on Read Endpoints**

## 1. Architecture
- **Single TTS Provider Selector** in `bridge/speech/speech-service.mjs`:
  - `preferredTtsProvider` (env `JARVIS_TTS_PROVIDER`, default: **`'gapiring-edge-v2'`**).
  - `fallbackToLocalUzbek` (default: **`true`**).
  - ElevenLabs remains **optional and backend-only** (`ELEVENLABS_API_KEY` stored safely in `.env`, `.gitignore` verified, never exposed to frontend or logs).
- **Single Global `AudioPlaybackManager`** in `src/lib/tts.ts`:
  - Shared across Gapiring, ElevenLabs, wake greetings, fillers, and AI answers.
  - Enforces unique `playbackId` / `taskId` / `messageId`, immediate cancel before replacement, duplicate `messageId` suppression, zero English browser TTS fallback for Uzbek, and visible **`■ TO'XTA`** button.

## 2. Live Status of ElevenLabs Key (Zero Secrets Printed)
- `GET /v1/user/subscription` → `401 missing_permissions`
- `GET /v1/voices` → `401 missing_permissions`
- `GET /v1/models` → `401 missing_permissions`
- **Action needed from owner:** Rotate the key exposed in chat and grant `text_to_speech` / `speech_to_text` (and optionally `user_read` / `voices_read`) before enabling ElevenLabs as active provider.

## 3. Verification
- Real Gapiring Edge v2 hard mid-generation cancel: **`265 ms`**, `15` event-loop ticks, `terminates=1` (`test/phase-224-tts-worker.test.mjs` **PASS**).
- Concurrent synthesis serialization: **`spawnCount === 1`** (`test/phase-22-voice-quality.test.mjs` **PASS**).
