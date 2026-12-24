# JARVIS Phase 2.1.1 — Local Uzbek Voice Activation Report (Option C)

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Primary Storage:** `C:\Users\VAKSINA\.jarvis\` (**`C:` drive ONLY**; `D:` and `E:` were **never** accessed, queried, or used)  
**Final Status:** **PARTIALLY VERIFIED** *(Real local offline Uzbek TTS `m1`/`f1`, WAV playback, offline Whisper Base Uzbek STT, 4 consecutive TTS→STT round-trips, Uzbek command intent routing, STT cancellation, `72/73` regression tests, and production build all **PASS**. Physical live **microphone** capture was **NOT TESTED**, and mid-frame WASM TTS `AbortSignal` preemption returned `false` — see Section 6.)*

**Security & Cost Baseline:** `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, no cloud audio uploads, no paid TTS, no CUDA packages, no `.env` secrets read or printed, root `package.json` / `package-lock.json` / `node_modules` untouched, `InputSandbox` preserved.

---

## 1. Installed Package Versions (Isolated on `C:`)

### Isolated TTS Runtime (`C:\Users\VAKSINA\.jarvis\tts-runtime\`)
- `gapiring@0.2.0`
- `onnxruntime-web@1.31.1`
- Root `package.json`: **`ROOT_PKG_GAPIRING=False`** | Root `package-lock.json`: **`ROOT_LOCK_GAPIRING=False`**

### Isolated CPython 3.12.10 CPU-Only STT Virtualenv (`C:\Users\VAKSINA\.jarvis\venv-voice\`)
- `torch==2.16.0+cpu` (`cuda_available=False` — zero CUDA packages)
- `transformers==4.57.6`
- `safetensors==0.8.0`
- `huggingface_hub==0.36.2`
- `numpy==2.5.5`
- `soundfile==0.14.0`
- `scipy==1.18.1`
- `pip==26.3.1`

---

## 2. Exact Model Files & Sizes

### Gapiring Edge v2 (`C:\Users\VAKSINA\.jarvis\models\gapiring-edge-v2\` — `112.43 MB` total)
| File | Size |
|---|---|
| `flow_lm_main_int8.onnx` | 72.76 MB |
| `mimi_decoder_int8.onnx` | 21.55 MB |
| `flow_lm_flow_int8.onnx` | 9.58 MB |
| `text_conditioner_int8.onnx` | 7.89 MB |
| `voices/f1.bin` (female) | 0.25 MB |
| `voices/m1.bin` (male) | 0.25 MB |
| `tokenizer.json` | 0.12 MB |
| `bundle.json` | 0.01 MB |

### Whisper Base Uzbek (`C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek\` — `278.77 MB` total)
| File | Size |
|---|---|
| `model.safetensors` | 276.95 MB |
| `vocab.json` | 0.99 MB |
| `merges.txt` | 0.47 MB |
| `tokenizer_config.json` | 0.27 MB |
| `normalizer.json` | 0.05 MB |
| `added_tokens.json` | 0.03 MB |
| `config.json`, `generation_config.json`, `preprocessor_config.json`, `special_tokens_map.json`, `LICENSE`, `NOTICE` | < 0.02 MB |

---

## 3. `C:` Storage Usage (Before & After)

- **`C:` Free Space Before:** **`59.54 GB`**
- **`C:` Free Space After:** **`57.68 GB`** (**`1.86 GB` total used**; safety floor `15 GB` easily maintained)

| Directory on `C:\Users\VAKSINA\.jarvis\` | Size |
|---|---|
| `venv-voice\` | 998.20 MB |
| `models\whisper-base-uzbek\` | 278.77 MB |
| `cache\` (`pip` + `npm`) | 255.70 MB |
| `tts-runtime\` | 150.36 MB |
| `models\gapiring-edge-v2\` | 112.43 MB |
| `voice-verify\` (`uzbek-m1.wav`, `uzbek-f1.wav`) | 0.42 MB |
| `backups\phase-2-1-1\` (3 original backups) | 0.07 MB |

---

## 4. Files Created / Backed Up / Updated

- **Backups saved:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-1-1\` (`bridge__speech__speech-service.mjs`, `bridge__server.mjs`, `bridge__language__language-profile.mjs`).
- **New:**
  - [bridge/speech/whisper_worker.py](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/whisper_worker.py) — fixed, audited JSON-lines stdin/stdout worker; forces `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `local_files_only=True`, `language="uz"`, `task="transcribe"`; decodes WAV strictly in memory (`io.BytesIO`); no `eval()`/`exec()`/`subprocess`.
  - [bridge/speech/local-whisper-stt.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/local-whisper-stt.mjs) — Node subprocess client with startup timeout, `AbortSignal` cancellation, and strict JSON-lines framing.
  - [bridge/speech/gapiring-tts.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/gapiring-tts.mjs) — loads `gapiring@0.2.0` explicitly from `C:\Users\VAKSINA\.jarvis\tts-runtime\`; supports `m1`/`f1`, 24 kHz mono Float32 streaming, 16-bit PCM WAV output, and `stop()` / `AbortSignal`.
  - [test/phase-211.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-211.test.mjs) — 4 automated tests covering untouched root `package.json`, worker security invariants, missing-path checks, and idle `stop()`.
- **Updated:**
  - [bridge/speech/speech-service.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/speech-service.mjs) — prefers local `GapiringEdgeTts` + local `LocalWhisperStt` when available; preserves Groq disabled default & ElevenLabs fallback & LRU cache.
  - [bridge/server.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs) — `/tts` prefers local offline Gapiring Edge v2 WAV output before optional ElevenLabs.
  - [test/uzbek-intelligence.test.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/uzbek-intelligence.test.mjs) — passes nonexistent dirs to keep the disabled/unavailable mock test deterministic now that real models exist locally.

---

## 5. Live Offline Verification Evidence (`C:\Users\VAKSINA\.jarvis\phase-2-1-1-evidence.json`)

| # | Live Check | Status | Actual Measured Evidence |
|---|---|---|---|
| 1 | Python 3.12 CPU venv & deps | **PASS** | `torch=2.16.0+cpu` (`cuda_available=False`), `transformers=4.57.6`, `safetensors=0.8.0`. |
| 2 | Whisper Base Uzbek offline load | **PASS** | `loadMs: 768ms`, `device: "cpu"`, `language: "uz"`, `task: "transcribe"`, `offline: true`. |
| 3 | Gapiring Edge v2 **male (`m1`)** WAV | **PASS** | `loadMs: 1691ms`, `latencyMs: 6900ms` (cold first take), `5.60s`, `268,844` B, `24 kHz`, 16-bit mono `RIFF/WAVE`. |
| 4 | Gapiring Edge v2 **female (`f1`)** WAV | **PASS** | `latencyMs: 2924ms`, `3.68s`, `176,684` B, `24 kHz`, 16-bit mono `RIFF/WAVE`. |
| 5 | Actual WAV playback (`SoundPlayer.PlaySync`) | **PASS** | `PLAYED_OK` on `uzbek-m1.wav`. |
| 6 | Round-trip #1 (`greeting_m1`) | **PASS** | Ref: `"Assalomu alaykum! Men JARVIS yordamchisiman, sizga qanday yordam bera olaman?"` → Hyp: `"assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordam bera olaman"` (**WER `0.30`, CER `0.1216`**, `stt: 1318ms`, `uz-Latn`). |
| 7 | Round-trip #2 (`status_f1`) | **PASS** | Ref: `"Kompyuter tizimi tayyor. Buyruqlaringizni tinglayapman."` → Hyp: `"kompyuter tizimi tayyor buyruqlaringizni tinglayapman"` (**WER `0.00`, CER `0.00`**, `stt: 864ms`, `uz-Latn`). |
| 8 | Round-trip #3 (`cmd_chrome`) | **PASS (intent routed)** | Ref: `"JARVIS, Chrome dasturini och."` → Hyp: `"jarvirus kromi dasturini och"` (**WER `0.50`, CER `0.1852`**, `stt: 695ms`, `intent: "open_resource"`). |
| 9 | Round-trip #4 (`cmd_memory`) | **PASS** | Ref: `"Kompyuterimning xotirasini tekshir."` → Hyp: `"kompyuterimning xotirasini tekshir"` (**WER `0.00`, CER `0.00`**, `stt: 672ms`, **`intent: "system_inspect"`**). |
| 10 | STT Cancellation (`AbortSignal`) | **PASS** | `sttCancelled: true`. |
| 11 | TTS mid-generation Cancellation | **FAIL / LIMITATION** | `ttsCancelled: false` — `onnxruntime-web` WASM ran synchronously on the Node event loop until the test sentence finished before the `120ms` `setTimeout` callback executed. |
| 12 | Physical **live microphone** capture | **NOT TESTED** | Only local synthesized WAV audio was tested; no live human mic recording was captured in this headless run. |
| 13 | Full regression suite (`node --test`) | **PASS** | `73` tests: **`72` passed, `0` failed, `1` skipped** (WSL-only), `duration_ms: 17413.9`. |
| 14 | Production build (`npm.cmd run build`) | **PASS** | `tsc -b && vite build` → `✓ built in 2.03s` (616 modules). |

---

## 6. Remaining Limitations & Honest Notes

1. **English proper nouns on `whisper-base-uzbek`:** Pure Uzbek sentences hit **`WER 0.00 / CER 0.00`**, while `"JARVIS, Chrome dasturini och."` transcribed as `"jarvirus kromi dasturini och"` (intent still routed cleanly to `open_resource`). Adding `kromi` / `jarvirus` ASR variant mappings or later testing `navai-uz/whisper-medium-uzbek` will improve brand names.
2. **TTS mid-frame cancellation:** Moving `GapiringEdgeTts` into a dedicated Node `worker_threads` worker will make mid-utterance `AbortSignal` preemption instantaneous without blocking the event loop.
3. **Physical microphone E2E:** Real human voice capture through the browser/HUD remains **NOT TESTED** until you start the Bridge and speak into your microphone (`npm.cmd start`).
4. **Browser Agent:** Not started, as instructed.

---

## 7. Rollback Instructions

```powershell
# 1. Restore backed-up source files
Copy-Item -Force 'C:\Users\VAKSINA\.jarvis\backups\phase-2-1-1\bridge__speech__speech-service.mjs' 'c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main\bridge\speech\speech-service.mjs'
Copy-Item -Force 'C:\Users\VAKSINA\.jarvis\backups\phase-2-1-1\bridge__server.mjs' 'c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main\bridge\server.mjs'

# 2. Remove isolated Phase 2.1.1 runtime, venv, models, and caches on C:
Remove-Item -Recurse -Force `
  'C:\Users\VAKSINA\.jarvis\tts-runtime', `
  'C:\Users\VAKSINA\.jarvis\venv-voice', `
  'C:\Users\VAKSINA\.jarvis\models', `
  'C:\Users\VAKSINA\.jarvis\cache', `
  'C:\Users\VAKSINA\.jarvis\voice-verify' -ErrorAction SilentlyContinue
```
*(Root `package.json`, `package-lock.json`, `node_modules`, `memory.json`, `audit*.jsonl`, and `.env` remain untouched.)*
