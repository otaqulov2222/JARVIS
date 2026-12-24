# JARVIS Phase 2.2.4 — Non-Blocking Local TTS Worker Report

- **Date:** 2026-12-23
- **Status:** **VERIFIED** *(automated worker tests + real Gapiring Edge v2 hard mid-generation cancellation + live HTTP Bridge `/tts`, `/tts/stream`, and live abort all **PASS**)*
- **Storage:** Gapiring remains isolated in `C:\Users\VAKSINA\.jarvis\tts-runtime\`; root `package.json` / `package-lock.json` untouched.

## 1. Root Cause Fixed
- In Phase 2.1.1, `GapiringEdgeTts` ran synchronous `onnxruntime-web` WASM synthesis on the main Node.js event loop, causing `ttsCancelled: false` when aborting mid-frame and stalling Bridge HTTP handling.

## 2. Architecture & Changed Files
- **Added:** `bridge/speech/gapiring-worker.mjs` — isolated `worker_threads` worker loading `gapiring@0.2.0` from `C:\Users\VAKSINA\.jarvis\tts-runtime\`, supporting both `buffered-wav` (24 kHz 16-bit mono PCM WAV) and genuine incremental `worker-chunked-pcm` (`Float32Array` chunks).
- **Rewrote:** `bridge/speech/gapiring-tts.mjs` — serialized job queue (`_chain`), lazy worker spawn/respawn, hard `worker.terminate()` on `stop()` / `AbortSignal` / timeout, `spawnCount` / `terminateCount` telemetry, `synthesizeStream()` async generator, zero orphaned workers.
- **Modified:** `bridge/server.mjs` — added `POST /tts/stream` (`worker-chunked-pcm`, `24000 Hz` `f32le`); updated `POST /tts` to forward `voice`/`role`/`manner`/`pace`, wire `req.on('close')` abort, and set honest header `x-jarvis-tts-streaming: buffered-wav`.
- **Modified:** `src/lib/tts.ts` — added `'gapiring-edge-v2'` to `diag.engine` union type (fixing `tsc -b`), tracked `currentFetchAbort` for barge-in cancellation, forwarded `voice`/`role`/`manner`/`pace` + `AbortSignal`, and read `x-jarvis-tts-provider`.
- **Added:** `test/phase-224-tts-worker.test.mjs`.
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2\` (`bridge__speech__gapiring-tts.mjs`, `bridge__server.mjs`, `src__lib__tts.ts`).

## 3. Streaming Honesty
- `POST /tts` returns `x-jarvis-tts-streaming: buffered-wav` (explicitly NOT described as streaming).
- `POST /tts/stream` returns `x-jarvis-tts-streaming: worker-chunked-pcm` (genuine incremental PCM chunks emitted from the worker thread as Gapiring yields them).

## 4. Before / After Evidence
| Metric | Phase 2.1.1 (Main Thread) | Phase 2.2.4 (`worker_threads`) |
|---|---|---|
| Real mid-generation cancel | **FAIL** (`ttsCancelled: false`) | **PASS (`253 ms`, `terminates=1`)** |
| Event-loop responsiveness during WASM | Blocked | **`15` timer ticks** in test; live `GET /health` **`6 ms`** during synthesis! |
| Live HTTP abort (`POST /tts`) | Stalled | **PASS (`abortedCleanly: true`, `215 ms`)** |
| `m1` live WAV (`POST /tts`) | 24 kHz WAV | **PASS** (`153,644` B, `24000 Hz`, `4322 ms` cold spawn+load) |
| `f1` live WAV (`POST /tts`) | 24 kHz WAV | **PASS** (`111,404` B, `24000 Hz`, `1762 ms` warm worker) |
| Real `POST /tts/stream` | Not implemented | **PASS** (`10` chunks, `207,360` B, `1430 ms`, `worker-chunked-pcm`) |
| Worker crash / error / restart recovery | N/A | **PASS** (mock + real respawn after hard terminate) |

## 5. Minor Known Note
- Startup banner in `bridge/server.mjs` still logs legacy `[jarvis] speech using browser fallback voice` even though `GET /speech/status` correctly reports `ttsProvider: "gapiring-edge-v2"` and `sttProvider: "local-whisper"`. Cosmetic only; left unchanged to minimize diff scope.
- `POST /tts/stream` currently does not emit `x-jarvis-pcm-format` header (returned `null` in probe; sample rate header `24000` and `x-jarvis-tts-streaming: worker-chunked-pcm` are present).

## 6. Rollback
Restore backed-up files from `C:\Users\VAKSINA\.jarvis\backups\phase-2-2\` and remove `bridge/speech/gapiring-worker.mjs`.
