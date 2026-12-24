# JARVIS Phase 2.2.11 — Automatic Language Detection Report

**Date:** 2026-12-24  
**Status:** **`PARTIALLY VERIFIED`** (architecture & automated tests implemented; live acoustic accuracy on owner UZ/RU/EN/mixed speech awaits real recordings + approved multilingual model)

---

## 1. Separated Language Configuration Model

Before Phase 2.2.11, `uiLanguage=uz-Latn` leaked directly into ASR decoding as `forceLanguage: 'uz'`.  
Now all four roles are strictly separated in [language-profile.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-profile.mjs):

| Setting | Default | Purpose |
|---|---|---|
| `uiLanguage` | `uz-Latn` | HUD interface language ONLY — **never** forces ASR decoder |
| `inputLanguage` | `auto` | Spoken ASR decoding mode (`auto`, or explicit override `uz` / `ru` / `en`) |
| `detectedSpeechLanguage` | `null` → runtime token | Per-utterance acoustic language ID emitted by recognizer (`extract_detected_language`) |
| `outputLanguage` | Mirror detected (fallback `uz-Latn`) | Response language (`uz-Latn`, `uz-Cyrl`, `ru`, `en`) |

---

## 2. Per-Utterance Acoustic Language Identification

- Verified all 3 local Whisper model checkpoints (`whisper-base-uzbek`, `whisper-small-uzbek`, `whisper-medium-uzbek`) have:
  - `is_multilingual: true`
  - `lang_to_id`: `99` languages
  - `forced_decoder_ids: {}` (no hidden override in `generation_config.json`)
- Updated [whisper_worker.py](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/whisper_worker.py) to:
  - Run with `gen_kwargs["forced_decoder_ids"] = None` and `gen_kwargs["language"] = None` when `inputLanguage='auto'`.
  - Extract the **real** predicted `<|lang|>` token and its **real softmax probability** (`languageConfidence`) from `outputs.scores` (never fabricated).
  - Return `languageMode: 'auto'` vs `'forced'` and `detectedLanguage: null` honestly when audio is `no_speech` / `too_short`.
- **Honest limitation:** Because `navai-uz/whisper-*-uzbek` are heavily Uzbek-fine-tuned, their acoustic discrimination between Russian, English, and Uzbek on short utterances (`"Salom JARVIS"`, `"Open Chrome"`, `"Открой Telegram"`) is **`PARTIALLY VERIFIED`** and **must** be measured on real owner speech recordings before trusting them in office conditions.

---

## 3. Language Classes & Response Mirroring

Updated [language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) to accept `detectedSpeechLanguage` alongside script/lexical scoring in [language-detection.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-detection.mjs):

- Uzbek Latin (`uz-Latn`) → responds in **`uz-Latn`**
- Uzbek Cyrillic (`uz-Cyrl`) → responds in **`uz-Cyrl`** (when mirroring) or **`uz-Latn`**
- Russian (`ru`) → responds in **`ru`** (added explicit switch phrase + mirror rule)
- English (`en`) → responds in **`en`**
- Mixed Uzbek/English (`uz-en`) / Uzbek/Russian (`uz-ru`) → preserves technical names (`Telegramni`, `Chrome'ni`, `Cursor`), defaults response to **`uz-Latn`** unless another primary language is unambiguous
- Unknown / low-confidence / silence → blocked by `transcript-validator.mjs` **before** orchestrator or Windows tool dispatch

---

## 4. What Remains (`NEEDS MODEL APPROVAL` / `NOT IMPLEMENTED`)

- Dedicated segment-level code-switching router (for single utterances switching mid-sentence between UZ and RU/EN) — **`NOT IMPLEMENTED`** (would benefit directly from `GigaAM-Multilingual-v2` streaming/E2E or dual-pass scoring after model approval).
- Real acoustic confusion matrix across 30 UZ + 15 RU + 15 EN + 15 mixed utterances — **`NEEDS OWNER RECORDING`**.
