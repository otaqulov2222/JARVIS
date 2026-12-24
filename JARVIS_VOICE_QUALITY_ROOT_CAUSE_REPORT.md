# JARVIS Phase 2.2 — Voice Quality Root Cause Report

- **Date:** 2026-12-24
- **Overall Voice Reliability Status:** **PARTIALLY VERIFIED** *(automated quality gate, silence hallucination fix, real `avgLogProb`, 18s VAD cap, and singleton TTS manager verified; **real human Uzbek speech accuracy remains `NEEDS REAL-WORLD TEST` / NOT claimed reliable**)*
- **Storage:** `C:` only (no Whisper Medium download, no model weights modified, `D:`/`E:` untouched)
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-voice-quality\` (11 original files preserved)

## 1. Confirmed Root Causes

| # | Owner-Observed Failure | Confirmed Root Cause (Code Reference) | Fix Applied |
|---|---|---|---|
| 1 | Unrelated hallucinated transcripts (e.g. journalism) | `bridge/speech/whisper_worker.py` ran greedy `model.generate(max_new_tokens=256)` on **untrimmed, unfiltered audio** (including silence/noise/hum) with **linear `np.interp` resampling**, **no waveform quality check**, **no `no_repeat_ngram_size` / `repetition_penalty`**, and **no real `avgLogProb`** confidence telemetry | Added `scipy.signal.resample_poly` band-limited resampling, real waveform metrics (`peak`, `rms`, `clipRatio`, `silenceRatio`, `speechDurationSec`), silence short-circuit, `0.25s` context-margin silence trim, `do_sample=False`, `no_repeat_ngram_size=3`, `repetition_penalty=1.1`, `max_new_tokens=128`, and real `avgLogProb` from `compute_transition_scores` |
| 2 | Incorrect transcript triggered long LLM response | `src/lib/voice.ts` and `bridge/speech/speech-service.mjs` forwarded any non-empty Whisper output straight to the AI orchestrator with **zero quality/hallucination gate** | Added `bridge/speech/transcript-validator.mjs` (`validateTranscriptQuality`) checking real waveform verdict (`no_speech`, `too_short`, `clipped`), real `avgLogProb < -1.15`, known Whisper hallucination patterns (including Cyrillic without `\b` bug), and repetition loops. Rejected transcripts never reach the orchestrator or tools; HUD asks the owner in Uzbek to repeat |
| 3 | Recording reached `32.6s` (exceeding `30s` limit) | `src/lib/vad.ts` relied **solely on `requestAnimationFrame(tick)`**, which Chromium throttles/pauses when a tab loses focus or is obscured, leaving `MediaRecorder` running indefinitely past `MAX_MS=20000` | Added hard wall-clock `setTimeout` cap (`MAX_COMMAND_MS=18000`) + `setInterval(processFrame, 250)` fallback ticker + `SILENCE_MS=900` + full cleanup + clear Uzbek duration-limit notice |
| 4 | Two different voices speaking simultaneously | `src/App.tsx` (`onWake` greeting) created `greeting = createSpeaker()` **without cancelling it** before `respond()` created a second `spk = createSpeaker()`. `src/lib/tts.ts` had **no global singleton playback lock** across speaker instances, allowing concurrent `<audio>`, fetches, and `speechSynthesis` streams to play over each other | Implemented centralized singleton `AudioPlaybackManager` in `src/lib/tts.ts` with unique `playbackId`/`taskId`/`messageId`, immediate cancel of previous active audio, stale-event ignore, duplicate `messageId` suppression, filler-vs-response protection, `stopAllSpeaking()`, and visible `■ TO'XTA` button in `src/ui/Hud.tsx` |

## 2. Live Measured Audio & Whisper Quality Evidence
| Audio Input | `origSR` → `16 kHz` | Duration / Trimmed / Speech | Peak / RMS / Clip / Silence | `avgLogProb` | Verdict | Output |
|---|---|---|---|---|---|---|
| Pure silence (`2.0s` zeros) | `16000 → 16000` | `2.0s / — / 0.0s` | `0.0 / 0.0 / 0 / 1.0` | `null` | `no_speech` | **`""` (`accepted: false`, ZERO hallucination!)** |
| `uzbek-m1.wav` *(TTS sample, NOT human speech!)* | `24000 → 16000` | `5.6s / 5.4s / 3.94s` | `0.7039 / 0.0918 / 0 / 0.2964` | **`-0.1025`** *(real measured)* | `ok` | `"assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordom bera olaman"` (`1856ms`) |

*Honest note:* Whisper Base (`navai-uz/whisper-base-uzbek`) **still** misrecognizes `"JARVIS"` as `"janriy aytsa"` and `"yordam"` as `"yordom"` on clean audio — real human Uzbek speech accuracy is **NOT** claimed reliable.

## 3. Security & Policy Verification
- `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `FREE_ONLY=true`, zero cloud uploads, zero paid APIs, zero model downloads.
- `rawTranscript` preserved immutably. No fabricated confidence scores.
