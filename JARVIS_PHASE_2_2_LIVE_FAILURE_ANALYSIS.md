# JARVIS Phase 2.2 — Live Failure Analysis Report

- **Date:** 2026-12-23 / 2026-12-24
- **Overall Phase 2.2 Status:** **PARTIALLY VERIFIED** *(real physical browser microphone test remains **NEEDS REAL-WORLD TEST**)*
- **Storage:** `C:` only (`57.6 GB` free; `D:` and `E:` untouched)
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-live-fix\` (13 original files preserved)

## 1. Stage-by-Stage Live Microphone Pipeline Audit
Live Bridge `/speech/status` metrics proved:
- `sttRequests: 1`, `sttSuccesses: 1`, `sttErrors: 0` — **that single request came from `verify-phase-2-2.mjs`, NOT from the owner's browser!**

| Pipeline Stage | Reached in Owner Test? | Format In → Out | Root Cause / Finding |
|---|---|---|---|
| 1. Browser microphone (`getMic`) | Unknown (no telemetry existed) | MediaStream audio | No stage telemetry exposed in HUD/Diagnostics; silent failure path |
| 2. VAD (`src/lib/vad.ts`) | Likely blocked or idle | Float32 energy → Blob | `AudioContext` created outside gesture; lacked auto-`resume()` guard inside `tick()`; error strings were English |
| 3. Wake-word detection (`src/lib/voice.ts`) | **Primary Silent-Drop Point** | Transcript → `WAKE.test()` | In `dormant` (`mode='wake'`), Whisper Base misrecognizes Uzbek `"JARVIS"` (e.g. `"janriy aytsa"`, `"jarvirus"`). `WAKE.test()` returned `false` and called `drop(...)` silently with zero HUD feedback |
| 4. Recording & WebM→WAV (`src/lib/wav-encoder.ts`) | Never reached Bridge | WebM/Opus → 16 kHz mono PCM WAV | Any exception in `convertBlobToPcmWav()` was caught and **swallowed** via `drop('could not reach the speech service')` — never shown to the user via `h.onError()` |
| 5. Bridge `POST /stt` | **NOT reached by browser** | `audio/wav` (`x-jarvis-lang: uz`) | Header name matches (`x-jarvis-lang`); verified directly via HTTP (`200 OK`, `1249 ms` inference) |
| 6. Local Whisper (`navai-uz/whisper-base-uzbek`) | Only via script | WAV → Uzbek Latin text | Offline `local-whisper` ready; `groqFallback.enabled=false`; zero cloud uploads |
| 7. Language Router / AI Orchestrator | Only via script | Text → intent/entities/params | Fixed `BARE_NAME` stripping greeting `"Assalomu alaykum, JARVIS."` so greetings now receive a reply |
| 8. Local TTS (`gapiring-edge-v2`) | Verified via HTTP | Text → 24 kHz mono WAV | **Critical UX bug found:** `src/lib/fillers.ts` fed **English** (`"Yes, sir?"`, `"Working on it, sir."`) into Gapiring Uzbek TTS; `src/lib/tts.ts` also fell back silently to English browser `speechSynthesis` if Gapiring failed |

## 2. Exact Root Causes of the Owner's Screenshot Failures
1. **English example sentence (`"hey jarvis, what's the weather looking like"`):** Hardcoded English `EXAMPLES` array + `"try"` + `"hey jarvis, ..."` inside `src/ui/Suggestions.tsx`.
2. **English-oriented wake label (`"KUTISH — 'HEY JARVIS' DENG"`):** Hardcoded in `src/lib/i18n.ts` and `src/ui/Hud.tsx` footer (`"hey jarvis"`).
3. **English UI across remaining components:** `src/ui/Hud.tsx`, `src/ui/Ignition.tsx`, `src/ui/Boot.tsx`, `src/ui/GestureGuide.tsx`, `src/ui/Diagnostics.tsx`, `src/App.tsx`, `src/lib/voice.ts`, `src/lib/vad.ts`, and `src/lib/fillers.ts`.
4. **Silent microphone/STT/wake drops:** `src/lib/voice.ts` swallowed both `convertBlobToPcmWav` errors and HTTP `4xx/5xx` errors with `drop()` instead of calling `h.onError()`, and had **no visible Push-to-Talk button** on the HUD (only hidden `Space` key).
5. **Silent TTS English fallback:** `src/lib/tts.ts` fell through to browser `speakNative()` even when active language was Uzbek (`uz-UZ`) with no installed Uzbek OS voice.
6. **Greeting swallowed:** `BARE_NAME` in `src/App.tsx` previously stripped `"Assalomu alaykum, JARVIS."` / `"Salom JARVIS."` and silently returned to `listen()`.

## 3. Fixes Applied
- Added structured zero-secret `window.__voice.pipeline` stage telemetry (`stage`, `rawMime`, `rawBytes`, `rawDurationMs`, `wavBytes`, `wavDurationSec`, `sampleRateHz`, `channels`, `httpStatus`, `sttProvider`, `sttLatencyMs`, `transcript`, `wakeMatched`, `lastError`) displayed live inside Diagnostics (`D`).
- Expanded wake regex for Uzbek natural/ASR variants (`JARVIS`, `Hey JARVIS`, `Salom JARVIS`, `Assalomu alaykum JARVIS`, `jarvirus`, `janriy aytsa`, `жарвис`, `жарвиз`).
- Added visible **Push-to-Talk button (`🎤 MIK`)** on the HUD command bar that bypasses wake-word gating immediately.
- Surfaced real **Uzbek error banners** on mic denial, audio conversion failure, HTTP STT error, or unintelligible command-mode audio — zero fabricated transcripts, zero silent drops.
- Added `if (ctx.state === 'suspended') void ctx.resume()` in `src/lib/vad.ts`.
- Blocked silent fallback to English browser TTS when active language is Uzbek (`src/lib/tts.ts`).
- Replaced English spoken fillers (`src/lib/fillers.ts`) with native Uzbek Latin/Cyrillic fillers.
- Updated `src/lib/capabilities.ts` so `engineLabel()` reports real `local-whisper` / `gapiring-edge-v2` instead of hardcoded `'ElevenLabs'`.
