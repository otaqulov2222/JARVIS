# JARVIS — Real Human Uzbek Speech ASR Comparison

- **Date:** 2026-12-24
- **Status:** **`READY_FOR_OWNER_RECORDING`** *(NO human recordings collected yet; ZERO synthetic results substituted as human speech)*
- **Recording Directory:** `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\` (`C:` ONLY; `D:`/`E:` untouched)
- **Production Bridge STT:** **UNCHANGED** (`navai-uz/whisper-base-uzbek`)
- **Security Policy:** `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, zero cloud uploads, zero AI orchestrator dispatch, zero Windows tool execution during benchmark.

## 1. Local Benchmark Studio Implemented
- **UI:** Open `http://localhost:5173/` → **`DIAGNOSTIKA`** → **`OVOZ BENCHMARK (15 BUYRUQ)`** ([src/ui/BenchmarkPanel.tsx](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/ui/BenchmarkPanel.tsx))
- **Backend:** Loopback-only `/benchmark/list`, `/benchmark/record`, `/benchmark/audio/:file`, `/benchmark/reference`, `/benchmark/recording/:id`, `/benchmark/run` ([bridge/speech/benchmark-runner.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/benchmark-runner.mjs))
- **Sequential Runner:** [scripts/benchmark_human_single.py](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/benchmark_human_single.py) — loads `base`, `small`, and `medium` in **separate sequential processes** (never simultaneously in RAM) and measures real `PeakWorkingSetSize` via `K32GetProcessMemoryInfo` on 64-bit Windows.
- **CLI Report Generator:** `node scripts/run-human-asr-benchmark.mjs` *(overwrites this file with the owner's actual human recording metrics once recordings exist).*

## 2. Prepared 15 Approved Uzbek Commands (Difficult Phrases: up to 3 Takes)
| # | ID | Category | Reference Sentence | Max Takes | Intent | Entities |
|---:|---|---|---|---:|---|---|
| 1 | `h01` | `greeting` | `Salom JARVIS.` | 3 | `greeting` | `JARVIS` |
| 2 | `h02` | `greeting` | `Assalomu alaykum, JARVIS.` | 3 | `greeting` | `JARVIS` |
| 3 | `h03` | `app_open` | `Telegramni och.` | 2 | `open_resource` | `Telegram` |
| 4 | `h04` | `app_open` | `Antigravity dasturini och.` | 3 | `open_resource` | `Antigravity` |
| 5 | `h05` | `mixed_it` | `Cursor orqali mana shu promptni yubor.` | 3 | — | `Cursor` |
| 6 | `h06` | `system_inspect` | `Kompyuterimning xotirasini tekshir.` | 2 | `system_inspect` | — |
| 7 | `h07` | `app_open` | `Chrome brauzerini och.` | 3 | `open_resource` | `Chrome` |
| 8 | `h08` | `app_open` | `Microsoft Edge dasturini och.` | 2 | `open_resource` | `Edge` |
| 9 | `h09` | `mixed_it` | `Excel dasturini ochib yangi jadval yarat.` | 2 | `open_resource` | `Excel` |
| 10 | `h10` | `file_lookup` | `Ish stolimdagi PDF fayllarni top.` | 2 | `file_lookup` | — |
| 11 | `h11` | `multi_step` | `Antigravity dasturini och va VaksinaMed loyihasini top.` | 3 | `file_lookup` | `Antigravity`, `VaksinaMed` |
| 12 | `h12` | `conversation` | `Menga bugungi ob-havo haqida ma'lumot ber.` | 2 | `conversation` | — |
| 13 | `h13` | `control` | `Men hozir bandman, keyingi buyruqni kut.` | 2 | `conversation` | — |
| 14 | `h14` | `control` | `To'xta, gapirishni bas qil.` | 2 | `stop_speaking` | — |
| 15 | `h15` | `file_lookup` | `Desktop ichidan 2026-yil yakuniy hisobotini top.` | 3 | `file_lookup` | — |

## 3. Prior Synthetic Baseline (STRICTLY SEPARATED — NOT Human Speech)
See [JARVIS_UZBEK_WHISPER_MODEL_COMPARISON.md](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/JARVIS_UZBEK_WHISPER_MODEL_COMPARISON.md) for the 8-utterance synthetic Gapiring TTS A/B smoke test (`BASE WER 0.292 / 826ms`, `SMALL WER 0.281 / 2415ms`, `MEDIUM WER 0.250 / 6772ms`).

## 4. How to Run the Real Human Benchmark
1. Refresh `http://localhost:5173/` (`Ctrl+Shift+R`) → click **`ISHGA TUSHIRISH`**.
2. Click **`DIAGNOSTIKA`** → **`OVOZ BENCHMARK (15 BUYRUQ)`**.
3. Record each command (click **`● YOZISH`**, speak naturally, click **`■ TO‘XTATISH`**). Replay with `<audio controls>` and edit reference text if needed.
4. Click **`BASE / SMALL / MEDIUM SOLISHTIRISH`** (or run `node scripts/run-human-asr-benchmark.mjs` to regenerate this Markdown file automatically with exact `WER`, `CER`, `Exact`, `Intent`, `Entity`, `Latency`, `Peak RAM`, and raw transcripts).
