# JARVIS Phase 2.2.13 — GigaAM v2 Production Adapter Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (implemented behind disabled-by-default feature flags; **production ASR remains `navai-uz/whisper-base-uzbek`**)

---

## 1. Files Created / Modified & Backups

- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-13\` (`language-profile.mjs`, `server.mjs`, `speech-service.mjs`)
- **Created:**
  - [bridge/speech/gigaam_worker.py](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/gigaam_worker.py) — isolated offline CPU-only JSON-lines worker (`venv-gigaam`, `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, pinned SHA `c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8`, in-memory `io.BytesIO` → `torch.Tensor` → `model.model.forward(..., language="auto")` + `_decode(...)`, zero `ffmpeg`, zero disk writes of audio, real Win32 `rssMB`/`peakRssMB`, honest `detectedLanguage: null` & `avgLogProb: null`).
  - [bridge/speech/gigaam-stt.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/gigaam-stt.mjs) — Node adapter (`checkGigaamAvailability()`, `LocalGigaamStt` with warm persistent worker, bounded timeout, `AbortSignal` kill/cleanup, `restart()` tracking, `stop()`, and metadata-only `recordShadowComparison()` writing to `C:\Users\VAKSINA\.jarvis\voice-benchmark\shadow-comparisons.jsonl`).
  - [test/phase-2213-gigaam-shadow.test.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-2213-gigaam-shadow.test.mjs) — 3 targeted tests covering default-off flags, single-response shadow mode & no-audio logging, `AbortSignal` cancellation, and preserved `manualStopLatch`.
- **Modified:**
  - [bridge/language/language-profile.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-profile.mjs) — added `provider: 'whisper'` (default), `gigaamEnabled: false` (`JARVIS_GIGAAM_ENABLED`), and `gigaamShadowMode: false` (`JARVIS_GIGAAM_SHADOW_MODE`).
  - [bridge/speech/speech-service.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/speech-service.mjs) — integrated `LocalGigaamStt` behind feature flags, added non-blocking `_runShadowGigaam()`, exposed full `stt.gigaam` health & `shadowMetrics` in `getStatus()`, and added `gigaamStt.stop()` inside `SpeechService.stop()`.

**Unchanged:** `src/scene/*`, Stage 4 UI, `src/lib/voice.ts`, `src/lib/voice-session-controller.ts` (`manualStopLatch`), `whisper-base/small/medium-uzbek`, `gapiring-edge-v2`, running Bridge/Vite services.

---

## 2. Feature Flag Matrix (Disabled by Default)

| Environment Variable | Default | Effect |
|---|---|---|
| `JARVIS_STT_PROVIDER` | **`whisper`** | Explicit STT selector (`whisper` \| `gigaam`) |
| `JARVIS_GIGAAM_ENABLED` | **`false`** | Allows `gigaam` to serve production traffic ONLY when `true` AND `JARVIS_STT_PROVIDER=gigaam` |
| `JARVIS_GIGAAM_SHADOW_MODE` | **`false`** | Runs GigaAM asynchronously on a copied WAV after Whisper Base responds; logs comparison metadata ONLY; **never** emits duplicate responses or tool calls |

---

## 3. Preserved STT Response Contract

`LocalGigaamStt.transcribeWav()` preserves every field expected by `SpeechService` and the Bridge:
`text`, `rawText`, `e2eText`, `language`, `detectedLanguage` (`null` — honest, never fabricated), `scriptDetectedLanguage`, `scriptDetectedMixed`, `languageConfidence` (`null`), `languageMode`, `task`, `durationSec`, `latencyMs`, `cpuTimeMs`, `rtf`, `provider: 'local-gigaam'`, `model: 'ai-sage/GigaAM-Multilingual-v2'`, `commitSha`, `audioQuality`, `avgLogProb` (`null`), `memory`.

---

## 4. Security & Privacy Verification

- `C:` drive only (`D:`/`E:` untouched); zero new model downloads; zero cloud audio uploads.
- Preserved: `ALLOW_WRITES=false`, `TELEGRAM_DIRECT_SEND=true`, `FREE_ONLY=true`, `GROQ_STT_ENABLED=false`.
- Shadow JSONL (`shadow-comparisons.jsonl`) stores **transcripts and timing/RAM metadata ONLY** — verified zero `wavBase64` / audio bytes persisted.
