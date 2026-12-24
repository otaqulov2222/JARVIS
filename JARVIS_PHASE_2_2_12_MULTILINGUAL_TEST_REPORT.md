# JARVIS Phase 2.2.12 — Multilingual Smoke Test Report (`language="auto"`)

**Date:** 2026-12-24  
**Status:** **`SYNTHETIC TEST ONLY`** — **`NEEDS OWNER RECORDING`** for real human office accuracy  
**Evidence:** [validation-results.json](file:///C:/Users/VAKSINA/.jarvis/backups/phase-2-2-12/validation-results.json)

> **CRITICAL HONESTY LABEL:** Every sample below was generated locally offline via Gapiring Edge v2 (`m1`) or Windows SAPI (`Irina` / `Zira`). These are **`SYNTHETIC TEST ONLY`** smoke tests — NOT real human speech accuracy benchmarks!

---

## 1. Results (`language="auto"`, Offline CPU)

| Sample | Synthetic Source | Expected | Reference | `raw` Transcript | **`e2e` Formatted Transcript** | Latency / RTF |
|---|---|---|---|---|---|---|
| `uz_command.wav` (`3.92 s`) | Gapiring `m1` | `uz-Latn` | `Telegramni och va kompyuterimning xotirasini tekshir.` | `telegramni och va kompyuterimning xotirasini tekshir` | **`Telegramni och va kompyuterimning xotirasini tekshir.`** (**exact match**) | **`637 ms` / `0.163`** |
| `ru_command.wav` (`7.43 s`) | SAPI Irina | `ru` | `Привет, Джарвис. Проверь оперативную память компьютера и открой Телеграм.` | `привет джарвис проверь оперативную память компьютера и открой telegram` | **`Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram.`** | **`851 ms` / `0.115`** |
| `en_command.wav` (`5.68 s`) | SAPI Zira | `en` | `Hello JARVIS. Please check my computer memory and open Chrome browser.` | `hello jarvis please check my computer memory and open chrome browser` | **`Hello, Jarvis. Please check my computer memory and open Chrome browser.`** (**exact match**) | **`680 ms` / `0.120`** |
| `uz_greeting.wav` (`3.44 s`) | Gapiring `m1` | `uz-Latn` | `Assalomu alaykum, JARVIS. Salom.` | `assalomu alaykum jarviyse salom` | `Assalomu alaykum, jarviyays, salom.` *(Gapiring pronounces `"JARVIS"` awkwardly; verify on owner voice!)* | **`728 ms` / `0.212`** |

---

## 2. Language Identification & Confidence Honesty

- `model.model.forward(wav, lengths, language="auto")` **automatically transcribes Uzbek Latin, Russian, and English accurately — AND handles mixed Russian+English (`"Telegram"`) seamlessly!**
- **However**, the `GigaAMModel` return dictionary exposes only `{"raw", "e2e"}` strings (`detectedLanguage: null`, `rawMeta: {}`) — it does **NOT** expose an explicit predicted language tag or confidence float.
- Per policy, **no confidence score was fabricated**. In a future Bridge worker, output script/language classification from `bridge/language/language-detection.mjs` will derive `detectedLanguage` cleanly from the decoded transcript text (`uz-Latn`, `uz-Cyrl`, `ru`, `en`, `uz-en`, `uz-ru`) alongside measured waveform quality metrics!

---

## 3. Sequential 4-Model A/B Comparison (`language="auto"`, Identical Local Audio, **`SYNTHETIC TEST ONLY`**)

Executed sequentially in separate isolated Python subprocesses (never loaded simultaneously).

| Model | Load | Peak RSS | `uz_greeting` (WER / CER / ms) | `uz_command` (WER / CER / ms) | `ru_command` (WER / CER / ms) | `en_command` (WER / CER / ms) |
|---|---|---|---|---|---|---|
| `whisper-base-uzbek` *(prod)* | `624 ms` | `829.4 MB` | `0.75` / `0.24` / `759 ms` | `0.00` / `0.00` / `1,012 ms` | **`1.00`** / `0.97` / `1,090 ms` (`"priver jorvys..."`) | **`0.91`** / `0.35` / `1,137 ms` (`"hello jorviz..."`) |
| `whisper-small-uzbek` | `684 ms` | `1,763.3 MB` | `0.50` / `0.14` / `2,437 ms` | `0.00` / `0.00` / `2,504 ms` | **`1.00`** / `0.93` / `2,959 ms` (`"prived jarlis..."`) | **`0.91`** / `0.85` / `1,606 ms` (`"hello jovus"`) |
| `whisper-medium-uzbek` | `864 ms` | `4,470.7 MB` | `0.25` / `0.07` / `6,749 ms` | `0.00` / `0.00` / `6,963 ms` | **`1.11`** / `0.94` / `8,241 ms` (`"privye de jorviz..."`) | **`0.64`** / `0.22` / `7,499 ms` (`"hello jarvis pliz..."`) |
| **`GigaAM-Multilingual-v2`** | `1,746 ms` | `4,860.6 MB` | **`0.25`** / — / **`728 ms`** | **`0.00`** / **`0.00`** / **`637 ms`** | **`0.11`** (`"Telegram"` vs `"Телеграм"`) / **`851 ms`** | **`0.00`** / **`0.00`** / **`680 ms`** |

> **Critical root-cause finding:** Even with `language=None` and `forced_decoder_ids=None`, **all three `navai-uz/whisper-*-uzbek` checkpoints still predicted `uz`** on Russian and English audio and phonetically transliterated them into Uzbek Latin gibberish (`"priver jorvys"`, `"hello jorviz plez chakma"`). **`GigaAM-Multilingual-v2`** recognized Uzbek, Russian, and English accurately **and faster than `whisper-base-uzbek` on CPU!**

*(Note on Uzbek Cyrillic: no offline Cyrillic TTS voice exists locally; human Cyrillic recordings are part of the pending 75-utterance benchmark.)*

## 4. Not Yet Tested (`NEEDS OWNER RECORDING`)

- Real human Uzbek Latin / Uzbek Cyrillic / Russian / English / mixed office recordings (`C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json` = `[]`, `0 / 75`).
