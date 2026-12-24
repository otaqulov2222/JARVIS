# JARVIS — Uzbek Whisper Model A/B Comparison Report (BASE vs SMALL vs MEDIUM)

- **Date:** 2026-12-24
- **Storage Policy:** Strictly **`C:` ONLY** (`D:` and `E:` NEVER accessed; HF cache `C:\Users\VAKSINA\.jarvis\models\hf\`)
- **Production STT Status:** **UNCHANGED** — `navai-uz/whisper-base-uzbek` remains active until the owner approves switching after testing real human recordings.
- **Human Speech Verification Status:** **`NEEDS REAL-WORLD TEST`** *(No owner-recorded human speech WAVs existed under `C:\Users\VAKSINA\.jarvis\voice-benchmark\`; the A/B table below uses an identical 8-utterance **synthetic Gapiring Edge v2 TTS** suite strictly labeled `synthetic_gapiring_tts` — NOT claimed as real human speech accuracy!)*

## 1. Sequential Download & Integrity Verification
| Model | Revision (SHA) | Path (`C:`) | Total Size | `model.safetensors` | Tensors | Duration | `C:` Free Before → After | `safetensors` SHA-256 |
|---|---|---|---|---|---|---|---|---|
| `navai-uz/whisper-base-uzbek` | *(pre-existing)* | `C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek` | `278.3 MB` | `277.0 MB` | — | *(preserved)* | — | *(preserved)* |
| `navai-uz/whisper-small-uzbek` | `4b432caf21c2752bca3384b5df1d41cf0da2801d` | `C:\Users\VAKSINA\.jarvis\models\whisper-small-uzbek` | **`924.02 MB`** | `966,995,080` B | `479` (`12/12`, `d=768`) | `166.83s` | `95.55 GB → 94.44 GB` | `3662e1baf3a9bc9a3b3df9bb75060c99708f8c461df19e0e3acd80ae6814411e` |
| `navai-uz/whisper-medium-uzbek` | `9c67dea55c8ac11f237d60ca0c32e5dc5a8c3de5` | `C:\Users\VAKSINA\.jarvis\models\whisper-medium-uzbek` | **`2,915.81 MB`** | `3,055,544,304` B | `947` (`24/24`, `d=1024`) | `438.48s` | `94.44 GB → 91.49 GB` | `8272ea94d51a470d9b0a7d93747085b1fe34285001860125202c1b4885e2b14c` |

*All 10 required files verified per model (`config.json`, `model.safetensors`, `preprocessor_config.json`, `tokenizer_config.json`, `added_tokens.json`, `generation_config.json`, `merges.txt`, `normalizer.json`, `special_tokens_map.json`, `vocab.json`). Zero model loading errors; offline `local_files_only=True` verified. **`C:` free remaining: `91.49 GB`** (floor: `15 GB`).*

## 2. Side-by-Side Isolated CPU Benchmark (`synthetic_gapiring_tts`, 8 identical samples)
Each model ran in its own separate Python process (`torch.float32`, CPU-only, `language="uz"`, `task="transcribe"`, `no_repeat_ngram_size=3`, `repetition_penalty=1.1`, `scipy.signal.resample_poly`). Small and Medium were **never** loaded simultaneously.

| Metric | **BASE** | **SMALL** | **MEDIUM** |
|---|---|---|---|
| Load Time (CPU) | **`667 ms`** | `752 ms` | `1,011 ms` |
| Avg Inference Latency | **`826 ms`** | `2,415 ms` | `6,772 ms` |
| Max Inference Latency | **`1,454 ms`** | `4,000 ms` | `11,472 ms` |
| **Avg WER** *(lower=better)* | `0.292` | `0.281` | **`0.250`** |
| **Avg CER** *(lower=better)* | `0.115` | `0.106` | **`0.084`** |
| Exact Phrase Rate | `2/8` | `2/8` | **`3/8`** |
| Intent Accuracy | `5/7` | `5/7` | `5/7` |
| Entity Accuracy | `2/6` | `2/6` | **`3/6`** |
| Peak RAM (RSS) | *Not captured* | *Not captured* | *Not captured* |

*Honest note on Peak RAM:* `ctypes.windll.psapi.GetProcessMemoryInfo` returned `-1.0` on this 64-bit Windows build (use `K32GetProcessMemoryInfo` / `psutil` next run).

### Per-Utterance Comparison
| ID | Expected | **BASE** (`WER` / `ms`) | **SMALL** (`WER` / `ms`) | **MEDIUM** (`WER` / `ms`) |
|---|---|---|---|---|
| `cmd_salom_m1` | `Salom JARVIS.` | `salom jarviyasi` (`0.50` / `757`) | `salom jarbiyasi` (`0.50` / `2191`) | `salom jarviyas` (`0.50` / `6702`) |
| `cmd_assalom_f1` | `Assalomu alaykum, JARVIS.` | `assalomu alaykum jarviays` (`0.33` / `718`) | `assalomu alaykum jarviy ays` (`0.67` / `2094`) | `assalomu alaykum jarviya ays` (`0.67` / `6610`) |
| `cmd_telegram_m1` | `Telegramni och.` | **`telegramni och`** (`0.00` / `629`) | **`telegramni och`** (`0.00` / `1876`) | **`telegramni och`** (`0.00` / `5053`) |
| `cmd_antigravity_f1` | `Antigravity dasturini och.` | `antigraviti dasturini och` (`0.33` / `603`) | `antigradate dasturini och` (`0.33` / `2200`) | **`antigravity dasturini och`** (`0.00` / `5772`) |
| `cmd_cursor_m1` | `Cursor orqali mana shu promptni yubor.` | `kosl oʻrta alim mana shu prompni yubor` (`0.67` / `955`) | `kursor orqali mana shu prompni yubor` (`0.33` / `2551`) | **`kursor orqali mana shu prompni yubor`** (`0.33` / `6862`) |
| `cmd_memory_f1` | `Kompyuterimning xotirasini tekshir.` | **`kompyuterimning xotirasini tekshir`** (`0.00` / `839`) | **`kompyuterimning xotirasini tekshir`** (`0.00` / `2332`) | **`kompyuterimning xotirasini tekshir`** (`0.00` / `6255`) |
| `cmd_chrome_m1` | `Chrome brauzerini och.` | `krom brauzerini och` (`0.33` / `652`) | `krom brauzerini och` (`0.33` / `2072`) | `krom brauzerini och` (`0.33` / `5451`) |
| `cmd_long_f1` | `Ish stolimdagi ikki ming yigirma oltinchi yil PDF hisobotini topib menga ko‘rsat.` | `... pdiyev ... koʻrsat` (`0.17` / `1454`) | **`... pdf ... koʻrsatdi`** (`0.08` / `4000`) | `... pideyev ... koʻrsatdi` (`0.17` / `11472`) |

## 3. Production Recommendation (NOT Applied Automatically)
- **Best Accuracy:** **`navai-uz/whisper-medium-uzbek`** — lowest WER (`0.250`), lowest CER (`0.084`), **exact `Antigravity`**, dramatically cleaner `Cursor` (`kursor orqali mana shu prompni yubor` vs Base's broken `kosl oʻrta alim...`). Tradeoff: **`~6.8s` avg latency** on CPU `float32` (longer commands `~11.5s`).
- **Best Speed/Accuracy Balance:** **`navai-uz/whisper-small-uzbek`** — `~2.4s` avg latency (nearly 3× faster than Medium), much cleaner `Cursor` & `PDF` than Base, smaller footprint.
- **Note on `"JARVIS"`:** Gapiring TTS itself reads `"JARVIS"` with an Uzbek phonetic accent, causing all three models to transcribe `jarviyas`/`jarbiyasi`. Real human Uzbek pronunciation MUST be tested before switching production.
- **Evidence JSONs:** `C:\Users\VAKSINA\.jarvis\whisper-download-evidence.json`, `C:\Users\VAKSINA\.jarvis\whisper-ab-comparison.json`.

## 4. Security & Policy Preserved
- `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`.
- Active production Bridge STT model (`whisper-base-uzbek`) **unchanged**.
- No cloud audio uploads, no CUDA packages installed, zero `.env` secrets read/printed.
