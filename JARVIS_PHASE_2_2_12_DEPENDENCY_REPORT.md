# JARVIS Phase 2.2.12 — Isolated Dependency Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (`INSTALL_EXIT=0`, CPU-only, zero CUDA packages, zero changes to `venv-voice` or project `package.json`)

---

## 1. Environment Paths

- **Real CPython 3.12:** `C:\Users\VAKSINA\AppData\Local\Programs\Python\Python312\python.exe` (`3.12.10`)
- **Isolated venv:** `C:\Users\VAKSINA\.jarvis\venv-gigaam\`
- **Pip cache:** `C:\Users\VAKSINA\.jarvis\cache\pip-gigaam\`
- **HF cache:** `C:\Users\VAKSINA\.jarvis\models\hf-gigaam\`
- **Temp dir:** `C:\Users\VAKSINA\.jarvis\tmp\gigaam\`
- **Validation script & records:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-12\`

---

## 2. Installed Core Packages (`venv-gigaam`)

| Package | Exact Version | Purpose |
|---|---|---|
| `torch` | **`2.16.0+cpu`** | CPU-only PyTorch runtime (zero CUDA wheels) |
| `torchaudio` | **`2.11.1+cpu`** | Mel/audio ops required by `modeling_gigaam.py` |
| `transformers` | **`4.57.6`** | `<5` AutoModel loader |
| `safetensors` | **`0.8.0`** | Offline safetensors weight loading |
| `omegaconf` | **`2.4.0`** | Model config schema |
| `sentencepiece` | **`0.2.3`** | `raw_tokenizer.model` & `e2e_tokenizer.model` |
| `soundfile` | **`0.14.0`** | In-memory WAV reading |
| `scipy` | **`1.18.1`** | Polyphase 16 kHz resampling |
| `numpy` | **`2.5.5`** | Audio array math |
| `tqdm` | **`4.70.2`** | Required top-level import |

**Deliberately NOT installed:** `onnx`, `onnxruntime`, `hydra-core` (only lazy-imported for optional ONNX export inside `modeling_gigaam.py`).  
**Note on `ffmpeg`:** Not on system `PATH`; `model.transcribe(wav_path)` fell back to `ffmpeg` and raised `FileNotFoundError`. Passing an in-memory `torch.Tensor` straight into `model.model.forward(wav_b, lengths, language="auto")` + `_decode(...)` runs **100% in memory with zero `ffmpeg` dependency**!

---

## 3. Isolation Verification

- `C:\Users\VAKSINA\.jarvis\venv-voice\`: **UNTOUCHED**
- `whisper-base/small/medium-uzbek`: **UNTOUCHED**
- `package.json` / `package-lock.json` / `node_modules`: **UNTOUCHED**
- `gapiring-edge-v2` / Stage 4 UI / Bridge / Vite: **UNTOUCHED**
