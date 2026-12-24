# JARVIS Phase 2.2.13 — Live Shadow Mode Benchmark Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED (SHADOW PIPELINE)`** / **`SYNTHETIC TEST ONLY`** / **`NEEDS OWNER RECORDING`**  
**Command:** `SpeechService` with `JARVIS_GIGAAM_ENABLED=false`, `JARVIS_GIGAAM_SHADOW_MODE=true` (`SHADOW_EXIT=0`, `PY_EXIT=0`).

> **Honesty notice:** These 3 shadow comparisons used local offline synthetic WAVs (`Gapiring m1` + `Windows SAPI Irina/Zira`). They verify the **shadow pipeline, warm worker lifecycle, latency, and RAM** — they are **NOT** a substitute for real human office recordings (`C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json` = `[]`).

---

## 1. Real Side-by-Side Shadow Mode Results (`shadow-comparisons.jsonl`)

| File | Primary Returned (`local-whisper`) | Primary Latency | Shadow (`local-gigaam`, `language="auto"`) | Shadow Latency | Shadow `scriptLang` | Peak RSS |
|---|---|---|---|---|---|---|
| `uz_command.wav` | `telegramni och va kompyuterimning xotirasini tekshir` | `1,060 ms` | **`Telegramni och va kompyuterimning xotirasini tekshir.`** | **`727 ms`** | `uz-Latn` | `4,826.0 MB` |
| `ru_command.wav` | `priver jorvys proverberi operativniy pomid kompyuteriga yadro telegram` | `1,236 ms` | **`Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram.`** | **`987 ms`** | `uz-ru` *(see note)* | `4,849.4 MB` |
| `en_command.wav` | `hello jorviz plez chakma kompyuter meʻmoriy inobin krom brauzer` | `1,308 ms` | **`Hello, Jarvis, please check my computer memory and open Chrome browser.`** | **`908 ms`** | `en` | `4,854.9 MB` |

### Worker Health Summary (`SpeechService.getStatus().stt.gigaam`)
- `enabled`: **`false`**
- `shadowMode`: **`true`**
- `activeAsProduction`: **`false`** *(Whisper Base remained the sole production provider!)*
- `workerWarm`: **`true`** (loaded **once** in **`1,906 ms`**, stayed warm across all 3 utterances!)
- `shadowRuns / shadowSuccesses / shadowErrors`: **`3 / 3 / 0`**
- **Peak RSS (GigaAM worker):** **`4,854.9 MB`** (`4.74 GB` / `63.84 GB` RAM = **`7.4%`**)
- **Shadow speedup vs Whisper Base:** **`1.25×–1.46×` faster** on CPU while fixing Russian & English completely!

---

## 2. Subtle Observation for Next Iteration

On `ru_command.wav` (`"Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram."`), `detectLanguage()` classified the mixed Cyrillic+Latin text as **`uz-ru`** rather than **`ru`** because `cyrillicRatio >= 0.45 && latinRatio >= 0.12` triggers mixed Uzbek/Russian heuristics when there is one English app name inside a Russian sentence. Tuning `language-detection.mjs` to distinguish `ru` + English tech term (`ru-en` / `ru`) from `uz-ru` is a clean follow-up before switching production.

---

## 3. Human Acceptance Checklist (`NEEDS OWNER RECORDING`)

To approve final production switch, test shadow mode with real owner microphone speech in ordinary office conditions:
1. Uzbek commands (`"Salom JARVIS."`, `"Telegramni och."`, `"Kompyuterimning xotirasini tekshir."`)
2. Russian commands (`"Привет, Джарвис."`, `"Открой Telegram."`)
3. English commands (`"Hello JARVIS."`, `"Open Chrome browser."`)
4. Mixed-language commands (`"Telegramni och va Saved Messages'ga yoz."`, `"Cursor orqali tekshir."`)
5. Verify **`C:\Users\VAKSINA\.jarvis\voice-benchmark\shadow-comparisons.jsonl`** has zero duplicate responses/tool calls and `manualStopLatch` stays OFF after clicking MIC OFF.
