# JARVIS Phase 2.2.10 — Acoustic Intelligence & Speaker Separation Report

**Date:** 2026-12-24  
**Status:** `HARDWARE LIMITED` / `MODEL_APPROVAL_REQUIRED` / `NEEDS REAL-WORLD TEST`  
**Zero Unapproved Downloads Policy:** No audio packages or speaker models were installed or downloaded.

## 1. Current Hardware & `venv-voice` Read-Only Audit

- **CPU:** Intel Xeon E5-2686 v4 (18C/36T), **RAM:** 64 GB, **GPU:** GTX 1650 (4 GB VRAM, CPU-first policy).
- **Audio Codec / Endpoint:** Realtek ALC897 (`VEN_10EC&DEV_0897`), `Микрофон (5- High Definition Audio Device)`, Microsoft generic inbox driver `10.0.19041.1`. Browser reports `48000 Hz / 1 channel`.
- **No USB microphone array or multi-capsule spatial array detected.** DOA and beamforming are **physically impossible** on the current mono analog jack.
- **Installed in `C:\Users\VAKSINA\.jarvis\venv-voice\`:** `torch`, `transformers`, `scipy`, `soundfile`.
- **Not installed (require separate approval):** `torchaudio`, `librosa`, `speechbrain`, `wespeaker`, `resemblyzer`, `df` (DeepFilterNet), `noisereduce`, `onnxruntime`, `webrtcvad`, `silero_vad`.

## 2. Proposed Local Download/Install Specification (STOP — Awaiting Owner Approval)

| Component | Purpose | Recommended Candidate | Est. Disk on `C:` | Cloud Upload |
|---|---|---|---:|---|
| Local Speaker Verification | Owner vs nearby office speaker embedding (NOT cryptographic auth) | `pyannote`/`speechbrain/spkrec-ecapa-voxceleb` or WeSpeaker ResNet34-LM | ~85–150 MB (weights + deps) | **NONE** |
| Local Speech Enhancement | Single-channel office noise reduction (fans, keyboard, murmur) | `RNNoise` / `DeepFilterNet3` (ONNX/CPU) | ~50–120 MB | **NONE** |
| Storage Target | Strictly isolated under `C:\Users\VAKSINA\.jarvis\models\` & `venv-voice\` | `C:` free now: **`91.25 GB`** (floor: `15 GB`) | Total `< 300 MB` | **NONE** |

**Explicit honesty boundary:** Even with ECAPA-TDNN + DeepFilterNet on a **single mono channel**, overlapping simultaneous speech (owner + coworker talking at the exact same moment) cannot be separated with 100% fidelity. A directional USB headset/array microphone remains the highest-leverage hardware upgrade.

## 3. Office Scenario Matrix

| Scenario | Status | Reality on Current Mono ALC897 |
|---|---|---|
| Owner vs office conversation | `MODEL_APPROVAL_REQUIRED` | Cannot distinguish target speaker without approved neural embedding model (no pitch/frequency fakes used). |
| Two people speaking simultaneously | `HARDWARE LIMITED` | Single analog channel lacks spatial separation. |
| Keyboard / mouse impulses | `NEEDS REAL-WORLD TEST` | Filtered by VAD `START_MS=110ms` + WebRTC NS; live office test pending. |
| AC / fan steady noise | `PARTIALLY VERIFIED` | Adaptive VAD floor + WebRTC NS handles steady background noise well by design. |
| TV / music with vocals | `NEEDS REAL-WORLD TEST` | Background vocals can still trigger hallucinations on `whisper-base-uzbek`. |
| Varying speaking distances | `NEEDS REAL-WORLD TEST` | AGC helps amplitude, room reverb degrades short-phrase Uzbek WER. |
| Owner speaking during JARVIS TTS | `PARTIALLY VERIFIED` | `echoCancellation: true` + `GUARD_BOOST=2.4` + `isEcho()` filter active. |
