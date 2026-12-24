# JARVIS Phase 2.2.10 — Real Uzbek ASR Report

**Date:** 2026-12-24  
**Status:** `NEEDS REAL-WORLD TEST` (`0` real human recordings collected yet)  
**Active Production Model:** `navai-uz/whisper-base-uzbek` (unchanged; zero redownloads)

## 1. Local Models Verified on `C:` (No Downloads Performed)

| Model | Path on `C:` | Actual Size | Role |
|---|---|---:|---|
| `navai-uz/whisper-base-uzbek` | `C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek\` | `278.8 MB` | Active production STT (CPU warm worker, `~625 ms` last live) |
| `navai-uz/whisper-small-uzbek` | `C:\Users\VAKSINA\.jarvis\models\whisper-small-uzbek\` | `924.0 MB` | Downloaded candidate (awaiting real human benchmark) |
| `navai-uz/whisper-medium-uzbek` | `C:\Users\VAKSINA\.jarvis\models\whisper-medium-uzbek\` | `2,915.8 MB` | Downloaded candidate (awaiting real human benchmark) |
| `islomov/gapi-uz-gapiring-v2` | `C:\Users\VAKSINA\.jarvis\models\gapiring-edge-v2\` | `112.4 MB` | Active local TTS (`122 ms` streaming TTFB) |

## 2. Human Benchmark Readiness Check

- `GET http://127.0.0.1:8787/benchmark/list`: **`15` approved Uzbek commands loaded**, all **`3` models (`base`, `small`, `medium`) report `ready: true`**, **`0` human recordings** saved in `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json`.
- Prior **synthetic** Gapiring TTS 8-sample A/B (`JARVIS_UZBEK_WHISPER_MODEL_COMPARISON.md`) is **NOT** substituted for real human speech:
  - Base: `WER 0.292` / `826 ms`
  - Small: `WER 0.281` / `2415 ms`
  - Medium: `WER 0.250` / `6772 ms`
- **Production switch rule enforced:** Active production STT stays on `whisper-base-uzbek` until the owner records real office-condition Uzbek speech via `DIAGNOSTIKA` → `OVOZ BENCHMARK (15 BUYRUQ)` and runs `scripts/run-human-asr-benchmark.mjs`.

## 3. Immutable Transcript & Intent Integrity

- Raw transcripts remain immutable (`rawTranscript` preserved separately from `normalizedTranscript`).
- New Uzbek **`telegram_send`** intent and slot extraction (`contact`, `message`, `isGroupOrBulk`) added in [bridge/language/language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) and [bridge/language/slot-extractor.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/slot-extractor.mjs), verified for both Latin and Cyrillic without guessing missing or ambiguous recipients.
