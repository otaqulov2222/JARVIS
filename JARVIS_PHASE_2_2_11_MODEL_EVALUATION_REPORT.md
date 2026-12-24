# JARVIS Phase 2.2.11 — Model Evaluation & Read-Only Preflight Report

**Date:** 2026-12-24  
**Status:** **`NEEDS MODEL APPROVAL`** (strictly read-only Hugging Face API metadata inspection; **ZERO** downloads and **ZERO** package installs performed)  
**Storage Check:** `C:` free space = **`96.61 GB`** (safety floor: `15 GB`; headroom: `81.61 GB`). `D:` / `E:` untouched.

---

## 1. Existing Local Models (Already on `C:\Users\VAKSINA\.jarvis\models\`, NO Redownload)

| Model | Local Size | Multilingual Config | Key Notes |
|---|---|---|---|
| `navai-uz/whisper-base-uzbek` | `278.8 MB` (13 files) | `is_multilingual=true`, `99` langs, `forced_decoder_ids={}` | Active production model; too weak on natural/office Uzbek (`~74M` params) |
| `navai-uz/whisper-small-uzbek` | `924.0 MB` (10 files) | `is_multilingual=true`, `99` langs, `forced_decoder_ids={}` | Available locally for A/B testing (`~244M` params) |
| `navai-uz/whisper-medium-uzbek` | `2,915.8 MB` (10 files) | `is_multilingual=true`, `99` langs, `forced_decoder_ids={}` | Available locally for A/B testing (`~769M` params; heavier CPU latency) |

---

## 2. Read-Only Candidate Model Metadata (From Hugging Face API, 2026-12-24)

| Candidate Repo | Revision SHA | License | Weight Files & Exact Size | Published Uzbek / Multilingual WER | ONNX | Required Deps Not Yet in `venv-voice` |
|---|---|---|---|---|---|---|
| **`ai-sage/GigaAM-Multilingual-v2`** *(top multilingual recommendation)* | `c9d7aee4afe99fcc50064ac3ebab35d7db6fbc36` | **MIT** | `model.safetensors`: **`1,501.8 MB`** + `vad.safetensors`: **`5.1 MB`** (total **`1,507.2 MB`**) | Uzbek **`3.70%`** (model card); supports `uz`, `ru`, `en` + **`language="auto"`**, streaming & built-in E2E punctuation/VAD | None in main repo | Needs checking `transformers 5.x` (currently `4.57.6`), `torchaudio`, `sentencepiece` (best in **separate isolated venv**!) |
| **`ali10x/ovoz-stt-v1-220m`** *(top lightweight Uzbek-only CPU option)* | `2296a867195b541cb369fcd71593b19cf5879f29` | **Apache-2.0** | **`onnx/ctc.int8.onnx`: `223.7 MB`** + `onnx/features.onnx`: `0.4 MB` (**`224.1 MB`** INT8 total); FP32 `onnx/ctc.onnx`: `844.3 MB`; `pytorch_model.bin`: `842.2 MB` | Uzbek spontaneous benchmark **`12.0%`** (INT8 ONNX: **`11.85%`** vs GigaAM v1 220M `15.3%`). **Uzbek Latin only** (NOT RU/EN!) | **YES (`int8` + `fp32`)** | `onnxruntime` (CPU wheel, NOT installed yet) for ONNX, OR `torchaudio`, `hydra-core`, `omegaconf`, `sentencepiece` for PyTorch |
| **`ai-sage/GigaAM-Multilingual` (v1)** `ctc` (220M) | `2f8a57144e6ec3adfd32fe0484d9ea9913305bc8` | **MIT** | `pytorch_model.bin`: **`842.3 MB`** | Uzbek CV `11.3%`, FLEURS `10.0%`, Internal `13.8%`; Russian CV `7.1%`, FLEURS `4.4%`; English FLEURS `12.2%` | None | `transformers==5.*`, `torch==2.10.*`, `hydra-core`, `omegaconf` |
| **`ai-sage/GigaAM-Multilingual` (v1)** `large_ctc` (600M) | branch `large_ctc` | **MIT** | `pytorch_model.bin`: **`2,233.1 MB`** (total **`2,233.2 MB`**) | Uzbek CV **`9.2%`**, FLEURS **`7.3%`**, Internal **`12.7%`**; Russian CV **`5.1%`**, FLEURS **`3.0%`**; English FLEURS **`9.4%`** | None | Same as v1 `ctc` (heavier RAM/CPU) |
| **`nvidia/stt_multilingual_fastconformer_hybrid_large_pc`** | — | **Gated / HTTP 401** | Inaccessible without HF token | Cannot inspect read-only without authentication | — | Requires HF login + NeMo stack (heavy) |

> **Warning:** Published benchmark WER values come from the model cards and do **NOT** guarantee identical accuracy on the owner's Realtek ALC897 mono microphone in an office environment.

---

## 3. Existing `C:\Users\VAKSINA\.jarvis\venv-voice` Environment (Read-Only Check)

Installed: `torch 2.16.0+cpu`, `transformers 4.57.6`, `safetensors 0.8.0`, `soundfile 0.14.0`, `scipy 1.18.1`, `numpy 2.5.5`, `huggingface_hub 0.36.2`.  
**Missing:** `torchaudio`, `onnxruntime`, `hydra-core`, `omegaconf`, `sentencepiece`.

---

## 4. Recommended Approval Options (Waiting for Owner Decision — NO Download Started)

1. **Option A (Best single multilingual UZ+RU+EN engine): `ai-sage/GigaAM-Multilingual-v2`**
   - Download: **`1,507.2 MB`** (~1.5 GB + ~2 GB temp cache/isolated venv deps) → remaining `C:` space **`~93 GB`** (well above `15 GB` floor).
   - Native **`language="auto"`**, built-in `vad.safetensors`, E2E punctuation, MIT license.
   - Install into a **separate isolated venv** (`venv-gigaam`) so `venv-voice` (`transformers 4.57.6` + Whisper models) stays 100% untouched and instantly reversible!
2. **Option B (Lightweight Uzbek-only CPU fallback): `ali10x/ovoz-stt-v1-220m` (INT8 ONNX only)**
   - Download: **`224.1 MB`** (`ctc.int8.onnx` + `features.onnx`) + `onnxruntime` CPU wheel (~20 MB) → remaining `C:` space **`~96.3 GB`**.
   - Caveat: **Uzbek Latin only** — still requires a multilingual model for Russian/English!
3. **Option C (Dual-engine hybrid, if desired later):** `GigaAM-Multilingual-v2` (primary UZ/RU/EN/auto) + keep local `whisper-small/medium-uzbek` or `ovoz-stt-v1-220m` INT8 for A/B comparison.
