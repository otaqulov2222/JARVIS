# JARVIS Phase 2.2.8 — Acoustic Intelligence Report

**Date:** 2026-12-24  
**Status:** `PARTIALLY VERIFIED` / `HARDWARE LIMITED` / `NEEDS REAL-WORLD TEST`  
**Constraint Compliance:** No new models downloaded; no cloud audio uploads; `GROQ_STT_ENABLED=false`; active production STT remains `navai-uz/whisper-base-uzbek` (`C:` free: `90.77 GB`).

## 1. Active Local Acoustic Pipeline

```text
Microphone (Realtek ALC897 HD Audio analog jack — mono in Chromium)
  → Browser getUserMedia constraints:
      echoCancellation: true
      noiseSuppression: true
      autoGainControl:  true
  → Actual applied settings & capabilities telemetry (`src/lib/audio.ts` + `Diagnostics.tsx`)
  → Local VAD (`src/lib/vad.ts`: running noise floor, hysteresis, GUARD_BOOST while TTS plays,
               hard wall-clock MAX_COMMAND_MS=18000, background-tab interval fallback)
  → Browser in-memory WebM/Opus → 16 kHz mono 16-bit PCM WAV (`src/lib/wav-encoder.ts`)
  → Bridge WAV validator (`bridge/speech/wav-validator.mjs`, rejects non-WAV with HTTP 415)
  → Owner Voice Profile gate (`bridge/speech/owner-profile.mjs` — honest `not_enrolled`, zero fake pitch check)
  → Local Whisper worker (`bridge/speech/whisper_worker.py`: waveform RMS/clip/silence check,
                          silence short-circuit, `no_repeat_ngram_size=3`, `avgLogProb`)
  → Transcript Validator (`bridge/speech/transcript-validator.mjs`)
  → Uzbek Language Router (`bridge/language/language-router.mjs`)
```

## 2. Changes Applied in Phase 2.2.8

- **[src/lib/audio.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/audio.ts):** Extended `ActiveMicInfo` to expose real `track.getSettings()` and `track.getCapabilities()` values (`echoCancellation`, `noiseSuppression`, `autoGainControl`, `latencyMs`, `channelCountCap`, `sampleRateCap`, `isHardwareArray`, `capabilitiesSupported`). Never infers a microphone array from the device name.
- **[src/ui/Diagnostics.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/Diagnostics.tsx):** Surfaces live AEC/NS/AGC applied booleans, channel capacity range, latency, honest `YO‘Q (HARDWARE LIMITED)` beamforming/array indicator, and owner speaker profile status (`RO‘YXATDAN O‘TMAGAN (model kutilmoqda)`).
- Preserved `VoiceSessionController` (`manualStopLatch`, monotonic `sessionGen`, absolute OFF latch, zero boot auto-start).

## 3. Office Environment Scenario Assessment

| # | Scenario | Status | Honest Technical Assessment |
|---|---|---|---|
| 1 | Normal office conversation nearby | `NEEDS REAL-WORLD TEST` | WebRTC NS + VAD reduces steady background murmur, but nearby human speech passes mono NS and can still trigger Whisper without an enrolled speaker-embedding model. |
| 2 | Several people talking in background | `HARDWARE LIMITED` | Single analog mic cannot spatially separate competing talkers (no DOA/beamforming). |
| 3 | Keyboard & mouse sounds | `NEEDS REAL-WORLD TEST` | Short impulse transients filtered by `START_MS=110ms` VAD + WebRTC NS; unverified against live desk typing. |
| 4 | Fan / AC constant noise | `PARTIALLY VERIFIED` | Adaptive noise floor (`FLOOR_UP=0.0008`) + WebRTC NS handles stationary noise well by design; requires live room SNR measurement. |
| 5 | Background music | `NEEDS REAL-WORLD TEST` | Music with vocals can trigger Whisper hallucinations on Base model; not yet benchmarked live. |
| 6 | Owner speaking from varying distances | `NEEDS REAL-WORLD TEST` | AGC helps level variation, but room reverberation degrades `whisper-base-uzbek` short-phrase accuracy. |
| 7 | Overlapping speech (owner + another person) | `HARDWARE LIMITED` | **Single-channel hardware limitation:** Cannot reliably separate overlapping voices without dedicated separation models (not approved for download) or multi-mic hardware. |
| 8 | Owner speaking during JARVIS TTS | `PARTIALLY VERIFIED` | Protected by `echoCancellation: true`, `GUARD_BOOST=2.4`, `SELF_GUARD_MS=350`, and `isEcho()` bag-of-words suppression; live acoustic echo test still pending. |

## 4. Known Blockers

1. **No physical microphone array** on the current Realtek ALC897 endpoint.
2. **Real human Uzbek speech recordings count = `0`** in `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\` (Whisper Medium and Small are downloaded locally but not yet evaluated on real human speech).
3. **No approved local neural speech-enhancement or speaker-embedding model** installed (awaiting separate owner approval before any download).
