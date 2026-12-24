# JARVIS Phase 2.2.1 — Live Microphone Pipeline Report

- **Date:** 2026-12-23
- **Status:** **PARTIALLY VERIFIED** *(server-side WAV pipeline & local Whisper offline STT **VERIFIED**; physical browser microphone capture **NEEDS REAL-WORLD TEST**)*
- **Storage:** `C:` only (`57.62 GB` free; `D:` and `E:` untouched)
- **Security Policy:** `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `persistAudio=false`, zero cloud audio uploads

## 1. Root Cause Fixed
- Previously, browser `MediaRecorder` (`src/lib/vad.ts`) emitted `audio/webm;codecs=opus`, while `bridge/speech/speech-service.mjs` / local offline Whisper (`whisper_worker.py`) required `RIFF/WAVE` PCM.
- That format mismatch blocked real browser microphone audio from reaching local Uzbek Whisper.

## 2. Changed & Added Files
- **Added:** `src/lib/wav-encoder.ts` — decodes WebM/Opus/Ogg/MP4 in browser memory via `AudioContext.decodeAudioData()`, downmixes to mono, resamples to `16000 Hz`, encodes 16-bit PCM `RIFF/WAVE`, enforces `MAX_AUDIO_DURATION_SEC=30`, `MAX_WAV_BYTES=15 MB`, `MIN_AUDIO_BYTES=256`, honors `AbortSignal`, and closes `AudioContext` immediately after decoding.
- **Modified:** `src/lib/voice.ts` — converts captured blob using `convertBlobToPcmWav()`, posts `audio/wav` to `POST /stt`, and surfaces structured JSON `{ error, code }` messages.
- **Modified:** `src/App.tsx` — aligned wake-word regex (`NAME` / `BARE_NAME` / `LEADING_NAME`) for Uzbek/Cyrillic/ASR variants (`jarviz`, `жарвис`, `жарвиз`, `salom`, `хей`, `эй`).
- **Added:** `bridge/speech/wav-validator.mjs` — strict header validation (`RIFF`/`WAVE`, `fmt `, `data`, PCM=1/IEEE float=3, 1–2 channels, 8–48 kHz, duration ≤ 30s, size ≤ 15 MB) + container sniffing (`wav`, `webm`, `ogg`, `mp4`, `unknown`) + structured error codes (`empty_audio`, `oversized_audio`, `unsupported_format`, `corrupt_audio`, `invalid_audio`).
- **Modified:** `bridge/speech/speech-service.mjs` — validates MIME & container & WAV structure; **refuses** non-WAV payloads when local Whisper is ready (`415 unsupported_format`) with **zero silent fallback to cloud STT**; honors `AbortSignal`.
- **Modified:** `bridge/server.mjs` — `POST /stt` wires `req.on('close')` abort and maps structured codes to HTTP `400` / `413` / `415` / `499` / `503`.
- **Added:** `test/phase-221-mic-pipeline.test.mjs`.
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2\` (`src__lib__vad.ts`, `src__lib__voice.ts`, `src__App.tsx`, `bridge__speech__speech-service.mjs`, `bridge__server.mjs`).

## 3. Verification Evidence
| Check | Method | Result |
|---|---|---|
| Valid 16 kHz / 24 kHz PCM & IEEE float WAV | `node --test test/phase-221-mic-pipeline.test.mjs` | **PASS** |
| Empty, short, missing `fmt`/`data`, truncated, oversized, bad format/channels/rate | `node --test test/phase-221-mic-pipeline.test.mjs` | **PASS** |
| Raw WebM/Opus refused without cloud fallback | Unit test + live `POST /stt` (`HTTP 415 unsupported_format`) | **PASS** |
| Pre-start `AbortSignal` cancellation | `node --test test/phase-221-mic-pipeline.test.mjs` | **PASS** |
| Live offline Whisper on `uzbek-m1.wav` | `POST /stt` (`HTTP 200`, `provider=local-whisper`, `language=uz`, `latencyMs=1249ms`, `roundTripMs=12809ms` cold start) | **PASS** |
| Browser TypeScript & Vite build | `npm.cmd run build` (`tsc -b && vite build`, `1.69s`) | **PASS** |
| Real physical microphone E2E | Interactive browser mic permission + human speech | **NEEDS REAL-WORLD TEST** |

Transcript observed on live `POST /stt` (`uzbek-m1.wav`):
> `assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordam bera olaman`

## 4. Exact Manual Instructions for Physical Microphone E2E
1. Open `http://localhost:5173/` in Chrome/Edge (both Vite `:5173` and Bridge `:8787` are running).
2. Allow microphone access when prompted.
3. Click the microphone control (or speak push-to-talk) and say: `"Assalomu alaykum, JARVIS. Kompyuterimning xotirasini tekshir."`
4. Open Diagnostics panel and confirm:
   - STT Provider = `local-whisper` (`navai-uz/whisper-base-uzbek`)
   - No `unsupported_format` or cloud fallback error
   - Raw transcript appears in the HUD chat and receives a local Uzbek response.
5. Note exact heard phrase, displayed transcript, and latency so Physical Microphone E2E can be promoted from `NEEDS REAL-WORLD TEST` to `VERIFIED`.

## 5. Rollback
Restore backed-up files from `C:\Users\VAKSINA\.jarvis\backups\phase-2-2\` and remove `src/lib/wav-encoder.ts` and `bridge/speech/wav-validator.mjs`.
