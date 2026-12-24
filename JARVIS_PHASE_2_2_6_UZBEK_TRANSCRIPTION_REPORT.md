# JARVIS Phase 2.2.6 — Uzbek Transcription Reality Report

- **Date:** 2026-12-24
- **Status:** **NOT RELIABLE FOR REAL HUMAN SPEECH (`NEEDS MODEL UPGRADE DECISION / OWNER TESTING`)**
- **Model Currently Active:** `navai-uz/whisper-base-uzbek` (~74M params, local CPU, offline-only)
- **Whisper Medium (`navai-uz/whisper-medium-uzbek`, `2.85 GB`):** **NOT downloaded** (awaits explicit separate owner approval)

## 1. Hard Live Evidence Recorded in Browser Test (Cycle 2 Ambient Audio)
During Cycle 2 of the live Chromium button test (NO human spoke an Uzbek command — only ambient/background audio on `Микрофон (5- High Definition Audio Device)` with RMS spike `0.6328`):
- **HTTP status:** `200 · local-whisper`
- **Actual raw transcript returned:**
  > `"eng koʻp tanlov davlat soliq qoʻmitasi tizimida oʻtkazilgan"`
- **Result:** The hallucination bypassed `no_speech` (because RMS was high from ambient noise) and bypassed `avgLogProb < -1.15` (Whisper Base emits confident Uzbek news/government sentences on noise!).

## 2. Clean Synthetic Audio Baseline (NOT Human Speech)
- `silence_2s.wav` → **`""`** (`accepted: false`, `no_speech`, zero hallucination).
- `uzbek-m1.wav` (`24 kHz → 16 kHz` via `scipy.signal.resample_poly`, `avgLogProb: -0.1025`) → `"assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordom bera olaman"` (still misrecognizes `"JARVIS"` and `"yordam"`).

## 3. Honest Assessment & Next Options (Zero Fabrication)
- Every layer around Whisper Base (CORS, WAV encoding, `scipy` resampling, silence trimming, 18s wall-clock cap, silence rejection, central ON/OFF `VoiceSessionController`, single TTS `AudioPlaybackManager`, permanent `DIAGNOSTIKA` button) is **working cleanly**.
- **The remaining bottleneck for Uzbek speech accuracy is two-fold:**
  1. **Hardware/room input:** `Микрофон (5- High Definition Audio Device)` picked up high-energy ambient noise (`RMS 0.63`). Owner should run **`MIKROFONNI SINASH (LOCAL)`** in Diagnostics to confirm clean quiet floor vs speech peak.
  2. **Model capacity (`whisper-base-uzbek`, 74M):** Too small for robust real-world Uzbek + brand names — it hallucinates fluent Uzbek news/government phrases on non-speech audio.
- **Recommended Owner Decision:**
  - First test your physical microphone using `MIKROFONNI SINASH (LOCAL)` and the new **`🎤 MIKROFONNI YOQISH`** toggle.
  - If accuracy remains unacceptable on clean speech, explicitly approve downloading **`navai-uz/whisper-medium-uzbek` (`2.85 GB`, C: only, `95.59 GB` free)** for controlled A/B comparison against Base on the real-speech benchmark (`uzbek-real-speech-benchmark.json`).
