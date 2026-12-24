# JARVIS Phase 2.1.1 — Local Uzbek Voice Installation Plan (APPROVAL GATE)

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Status:** **WAITING FOR EXPLICIT APPROVAL — NOTHING HAS BEEN INSTALLED OR DOWNLOADED.**  
**Storage Policy:** **`C:` drive ONLY** (`C:\Users\VAKSINA\.jarvis\`). **`E:` drive is strictly excluded and was never accessed.**  
**Security Policy:** `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, no paid TTS, no cloud audio uploads, audio kept in memory by default, `InputSandbox` preserved, no arbitrary AI-executed Python code.

---

## 1. Hardware & Runtime Preflight (Measured Read-Only)

| Resource | Measured Value |
|---|---|
| **CPU** | Intel Xeon E5-2686 v4 @ 2.30 GHz — **18 cores / 36 logical threads** |
| **RAM** | **63.84 GB total** / **49.08 GB free** |
| **GPU** | NVIDIA GeForce GTX 1650 — **4 GB VRAM** (Driver `32.0.15.8253`) *(CPU-first plan used below; CUDA optional later)* |
| **Drive `C:` (PRIMARY)** | 238.36 GB total / **59.68 GB free** |
| **Drive `D:`** | 111.68 GB total / 9.40 GB free *(not used)* |
| **Drive `E:`** | **EXCLUDED — never accessed or queried** |
| **Real CPython** | **`Python 3.12.10` (64-bit)** at `C:\Users\VAKSINA\AppData\Local\Programs\Python\Python312\python.exe` (`IS_STORE=False`) |
| **Python Stubs Ignored** | `WindowsApps\python.exe`, `WindowsApps\python3.exe` *(will NOT be used)* |
| **Installed Python Packages** | `pip==25.0.1` only (clean base environment) |
| **Node.js / npm** | `v26.14.0` / `11.21.3` |
| **Relevant Node Packages** | `@huggingface/transformers@3.8.1`, `onnxruntime-node@1.21.0`, `onnxruntime-web@1.22.0-dev.20250409-89f8206ba4`, `kokoro-js@1.2.1`, `@picovoice/porcupine-web@4.0.1` |
| **`gapiring` Package** | **NOT installed** |
| **Local Model Caches (`C:`)** | `C:\Users\VAKSINA\.cache\huggingface\hub` = ABSENT; `C:\Users\VAKSINA\.jarvis\models` = ABSENT |

---

## 2. Critical Compatibility Findings (From Official Registry / HF Metadata)

### A. Local TTS — `gapiring` Edge v2 (`islomov/gapi-uz-gapiring-v2`)
- **npm Package:** `gapiring@0.2.0` (`36 KB` unpacked, `engines: node >= 18`, dependency: `onnxruntime-web: ^1.23.2`).
- **Node/Kokoro Note:** `kokoro-js@1.2.1` currently pins `onnxruntime-web@1.22.0-dev.*` at top level, so npm will isolate `onnxruntime-web@^1.23.2` under `node_modules/gapiring/node_modules/` without breaking `kokoro-js`.
- **Runtime:** Pure CPU/ONNX/WASM — zero GPU required.
- **Output:** 24 kHz mono Float32 streaming chunks (easily encoded to playable standard PCM WAV).
- **Voices:** Female (`f1`) and Male (`m1`), Uzbek Latin output with native English tech/brand pronunciation.
- **Exact Edge v2 Model Files (`112.91 MB` total, all `int8` ONNX):**

| File | Exact Size |
|---|---|
| `edge/bundle.json` | 0.01 MB |
| `edge/flow_lm_flow_int8.onnx` | 9.58 MB |
| `edge/flow_lm_main_int8.onnx` | 72.76 MB |
| `edge/mimi_decoder_int8.onnx` | 21.55 MB |
| `edge/text_conditioner_int8.onnx` | 7.89 MB |
| `edge/tokenizer.json` | 0.12 MB |
| `edge/voices/f1.bin` + `edge/voices/f1.npy` | 0.50 MB |
| `edge/voices/m1.bin` + `edge/voices/m1.npy` | 0.50 MB |
| **Total Edge v2 Assets** | **~112.91 MB** |

### B. Local STT — `navai-uz/whisper-base-uzbek`
- **CRITICAL FINDING:** **`ONNX = false`** — Hugging Face repo contains **ONLY PyTorch `model.safetensors`** (no `.onnx` export exists upstream).
- **Consequence:** **`@huggingface/transformers@3.8.1` (Transformers.js) CANNOT load `navai-uz/whisper-base-uzbek` directly.**
- **Proposed Architecture (Safe Isolated Python Worker):**
  - Create an isolated CPython 3.12 virtualenv on `C:`: **`C:\Users\VAKSINA\.jarvis\venv-voice\`**.
  - Install CPU-only PyTorch (`torch` CPU wheel — avoids ~2.5 GB CUDA download; fits comfortably on 18-core Xeon + 64 GB RAM).
  - Run a **fixed, static, audited local worker script** (`bridge/speech/whisper_worker.py`) spawned by `bridge/speech/speech-service.mjs`.
  - Communication: strict **local stdin/stdout JSON-lines** (`{"id","op":"transcribe","wavBase64","language":"uz","task":"transcribe"}` → `{"id","ok","text","latencyMs","language":"uz"}`).
  - Forces `language="uz"`, `task="transcribe"`, keeps audio strictly in memory (zero disk audio persistence), supports abort/cancellation via `AbortSignal` / kill, and **never** executes arbitrary AI-generated Python code.
- **Exact Model Files (`278.99 MB` total, Apache 2.0):**

| File | Exact Size |
|---|---|
| `model.safetensors` | 276.95 MB |
| `vocab.json` | 0.99 MB |
| `merges.txt` | 0.47 MB |
| `tokenizer_config.json` | 0.27 MB |
| `family_scaling.png` *(optional, skip)* | 0.21 MB |
| `normalizer.json` | 0.05 MB |
| `added_tokens.json` | 0.03 MB |
| `config.json`, `generation_config.json`, `preprocessor_config.json`, `special_tokens_map.json`, `LICENSE`, `NOTICE`, `README.md` | ~0.02 MB |
| **Total Model Weights + Config** | **~278.99 MB** |

*(Optional later upgrade once verified: `navai-uz/whisper-medium-uzbek` is ~769M params / ~3 GB safetensors; NOT included in this initial install plan.)*

---

## 3. Exact Disk Requirements Summary (All on `C:` Only)

| Component | Target Location (`C:` ONLY) | Estimated Disk Space |
|---|---|---|
| `gapiring@0.2.0` + nested `onnxruntime-web@^1.23.2` | `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main\node_modules\gapiring` | ~30 – 60 MB |
| Gapiring Edge v2 `int8` ONNX model bundle | `C:\Users\VAKSINA\.jarvis\models\gapiring-edge-v2\` | ~113 MB |
| Isolated Python 3.12 CPU STT venv (`torch` CPU, `transformers`, `safetensors`, `huggingface_hub`, `numpy`, `soundfile`, `scipy`) | `C:\Users\VAKSINA\.jarvis\venv-voice\` | ~1.0 – 1.4 GB |
| `navai-uz/whisper-base-uzbek` weights & tokenizer | `C:\Users\VAKSINA\.jarvis\models\hf\` | ~279 MB |
| Temporary pip/download cache (can be cleared after install) | `C:\Users\VAKSINA\.jarvis\cache\pip\` | ~300 – 400 MB |
| **Total Estimated Peak Footprint** | **`C:\Users\VAKSINA\.jarvis\` + `node_modules\gapiring`** | **~1.7 – 2.2 GB** |
| **Remaining Free Space on `C:` After Install** | **`59.68 GB` → `~57.5 GB` free** | **Well above safety floor** |

---

## 4. Exact Packages & Installation Commands (WAIT FOR APPROVAL)

> **Do NOT run these until you approve.** All paths stay strictly on `C:`.

### Step 1 — Create `C:\Users\VAKSINA\.jarvis\` storage directories (keep off `E:`)
```powershell
New-Item -ItemType Directory -Force `
  'C:\Users\VAKSINA\.jarvis\models\hf', `
  'C:\Users\VAKSINA\.jarvis\models\gapiring-edge-v2', `
  'C:\Users\VAKSINA\.jarvis\cache\pip' | Out-Null
```

### Step 2 — Install `gapiring@0.2.0` (Local Uzbek TTS)
```powershell
Set-Location 'c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
npm.cmd install gapiring@0.2.0 --no-audit --no-fund
```
*(If peer conflicts occur with `kokoro-js`'s older `onnxruntime-web`, install inside an isolated helper folder `C:\Users\VAKSINA\.jarvis\tts-runtime\` instead of modifying root `package.json`.)*

### Step 3 — Create Isolated CPython 3.12 STT Virtualenv (CPU-Only PyTorch)
```powershell
$env:PIP_CACHE_DIR = 'C:\Users\VAKSINA\.jarvis\cache\pip'
& 'C:\Users\VAKSINA\AppData\Local\Programs\Python\Python312\python.exe' -m venv 'C:\Users\VAKSINA\.jarvis\venv-voice'
& 'C:\Users\VAKSINA\.jarvis\venv-voice\Scripts\python.exe' -m pip install --upgrade pip
& 'C:\Users\VAKSINA\.jarvis\venv-voice\Scripts\python.exe' -m pip install `
  torch --index-url https://download.pytorch.org/whl/cpu
& 'C:\Users\VAKSINA\.jarvis\venv-voice\Scripts\python.exe' -m pip install `
  "transformers>=4.40,<5" safetensors huggingface_hub numpy soundfile scipy
```

### Step 4 — Download Exact Model Files to `C:\Users\VAKSINA\.jarvis\models\`
```powershell
$env:HF_HOME = 'C:\Users\VAKSINA\.jarvis\models\hf'
$env:HUGGINGFACE_HUB_CACHE = 'C:\Users\VAKSINA\.jarvis\models\hf\hub'
& 'C:\Users\VAKSINA\.jarvis\venv-voice\Scripts\python.exe' -c "
from huggingface_hub import snapshot_download
snapshot_download(
    repo_id='navai-uz/whisper-base-uzbek',
    ignore_patterns=['*.png', 'README.md'],
    local_dir=r'C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek',
)
snapshot_download(
    repo_id='islomov/gapi-uz-gapiring-v2',
    allow_patterns=['edge/*'],
    local_dir=r'C:\Users\VAKSINA\.jarvis\models\gapiring-edge-v2',
)
print('DOWNLOAD_OK')
"
```

### Step 5 — Wire & Verify Locally (After Approval)
1. Add audited local worker `bridge/speech/whisper_worker.py` (fixed JSON-lines protocol, `language="uz"`, `task="transcribe"`, in-memory WAV decoding, no disk audio persistence).
2. Add Gapiring Edge v2 adapter (`bridge/speech/gapiring-tts.mjs`) with `m1`/`f1` voices, WAV encoding verification, streaming compatibility, and cancel/stop support.
3. Wire both into `bridge/speech/speech-service.mjs` with `HF_HOME` / `JARVIS_MODELS_DIR` anchored to `C:\Users\VAKSINA\.jarvis\models\`.
4. Verify with real Uzbek TTS WAV output → feed into `whisper_worker.py` (closed-loop round-trip) → test real Uzbek voice / consecutive turns / Uzbek Windows command → run full `node --test` + `npm.cmd run build`.

---

## 5. Rollback Procedure

If anything fails or you want to completely remove the local voice stack:
```powershell
# 1. Remove isolated Python STT venv, model caches, and pip cache
Remove-Item -Recurse -Force 'C:\Users\VAKSINA\.jarvis\venv-voice' -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force 'C:\Users\VAKSINA\.jarvis\models' -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force 'C:\Users\VAKSINA\.jarvis\cache' -ErrorAction SilentlyContinue

# 2. Remove gapiring npm package (if added to root package.json)
Set-Location 'c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
npm.cmd uninstall gapiring
```
*(Existing `memory.json`, `audit*.jsonl`, `captures`, `workspace`, `.env`, and all Phase 1–2.1 code remain completely untouched.)*

---

## 6. Approval Gate — Reply to Proceed

Please confirm which option you approve:
- **Option A (Recommended):** Approve Steps 1–5 (`gapiring@0.2.0` + Edge v2 `~113 MB` + isolated CPython 3.12 CPU STT venv + `navai-uz/whisper-base-uzbek` `~279 MB`, all strictly on `C:\Users\VAKSINA\.jarvis\`, total `~1.7–2.2 GB`).
- **Option B (TTS Only first):** Install `gapiring@0.2.0` + Edge v2 (`~160 MB` total) and verify real Uzbek male/female WAV output before installing the Python STT venv.
- **Option C (Isolated `tts-runtime`):** Same as Option A, except install `gapiring@0.2.0` in `C:\Users\VAKSINA\.jarvis\tts-runtime\` so root `package.json` is completely untouched.

**No installation or download has started. Waiting for your explicit approval.**
