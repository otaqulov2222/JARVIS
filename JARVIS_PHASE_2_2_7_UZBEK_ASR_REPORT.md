# JARVIS Phase 2.2.7 — Uzbek ASR Model Investigation & Preflight Report

- **Date:** 2026-12-24
- **Status:** **PREFLIGHT COMPLETE — NO NEW MODEL DOWNLOADED (STOPPED PENDING EXPLICIT APPROVAL)**
- **Human Uzbek Speech Accuracy Status:** **`NOT RELIABLE / NEEDS REAL-WORLD TEST`**
- **Hardware:** Intel Xeon E5-2686 v4 (18C/36T), 64 GB RAM, GTX 1650 (4 GB VRAM, CPU-first), **`C:` free: `95.56 GB`**

## 1. Read-Only Hugging Face Metadata Preflight (Zero Downloads)
| Model | Status | Total Size | `model.safetensors` | ONNX | Downloads | Leaves Free on `C:` |
|---|---|---|---|---|---|---|
| `navai-uz/whisper-base-uzbek` *(active)* | `200` | `278.3 MB` | `277.0 MB` | `false` | `315` | `95.56 GB` |
| `navai-uz/whisper-small-uzbek` | `200` | **`923.5 MB`** | `922.2 MB` | `false` | `1,245` | `~94.66 GB` |
| `navai-uz/whisper-medium-uzbek` | `200` | **`2,915.3 MB` (~2.85 GB)** | `2,914.0 MB` | `false` | `3,995` | `~92.71 GB` |

*Compatibility:* All three are pure PyTorch `safetensors` and work with the existing isolated Python worker (`C:\Users\VAKSINA\.jarvis\venv-voice\`, CPU-first `torch.float32`, zero CUDA assumptions). Both Small and Medium keep **> 92 GB free on `C:`** (floor `15 GB`).

## 2. Uzbek Understanding Pipeline Improvements (Implemented Now)
- Added explicit **`intent: 'greeting'`** in `bridge/language/language-router.mjs` so bare greetings (`"Salom JARVIS."`, `"Assalomu alaykum, JARVIS."`, `"Salom jari yuzmi"`) are recognized as greetings rather than arbitrary computer tasks.
- Added owner-observed ASR variant (`jari yuzmi` / `jari yuz` / `jar yuz` → `JARVIS`) inside `bridge/language/entity-resolver.mjs` while keeping **`rawTranscript` 100% immutable**.
- Verified all 7 Phase 2.2.7 target utterances cleanly in `test/phase-227.test.mjs`:
  - `"Salom JARVIS."` → `intent=greeting`, `JARVIS`
  - `"Assalomu alaykum, JARVIS."` → `intent=greeting`, `JARVIS`
  - `"Salom jari yuzmi"` → `intent=greeting`, `JARVIS` (`rawTranscript` preserved)
  - `"Telegramni och."` → `intent=open_resource`, `app=Telegram`
  - `"Antigravity dasturini och."` → `intent=open_resource`, `app=Antigravity`
  - `"Cursor orqali mana shu promptni yubor."` → `app=Cursor`
  - `"Chrome brauzerini och."` → `intent=open_resource`, `app=Chrome`
  - `"Kompyuterimning xotirasini tekshir."` → `intent=system_inspect`

## 3. Approval Request Before Any Download
A/B comparison with real owner recordings requires downloading one or both candidates to `C:\Users\VAKSINA\.jarvis\models\`:
- **Option 1 (Fastest CPU upgrade):** `navai-uz/whisper-small-uzbek` (`923.5 MB`)
- **Option 2 (Strongest local Uzbek model):** `navai-uz/whisper-medium-uzbek` (`2.85 GB`)

**Stopped before download as instructed.** Approve Option 1, Option 2, or both to run the live A/B comparison.
