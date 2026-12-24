# JARVIS Phase 2.1 — Uzbek Intelligence Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Phase Status:** **PARTIALLY VERIFIED (Core, Brain Prompts, UI, 60-case Text Eval, Tests & Build PASS — Live Uzbek Audio STT/TTS & Hardware Voice Loop NOT TESTED)**  
*(Per Phase 2.1 completion rule, this phase is **not** marked fully verified merely because tests and build pass: live Uzbek microphone transcription, live Uzbek speech playback, and live Uzbek computer-command E2E through a restarted Bridge remain pending model/audio setup.)*

**Security & Cost Baseline:** `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `ALLOW_WRITES=false`, `AUTO_TOP_UP=false`, `GROQ_STT_ENABLED=false`, `persistAudio=false`, `InputSandbox` unchanged, no secrets exposed in frontend/reports, no large models auto-downloaded, no extra npm packages installed.

---

## 1. Existing Voice Pipeline Audit

| Component | Before Phase 2.1 | Issue Found | Fix Applied |
|---|---|---|---|
| `src/lib/voice.ts` | Browser `SpeechRecognition` fallback hardcoded `rec.lang = 'en-GB'` | Ignored Uzbek completely; silently transcribed in English | Uses active language tag (`uz-UZ` for `uz-Latn`/`uz-Cyrl`/`auto`, `en-GB` for `en`), sends `x-jarvis-lang` header to `/stt` |
| `src/lib/voice.ts` | `norm()` used `/[^a-z0-9' ]+/g`; `WAKE` / `OVERRIDE` / `CONTINUES` were English-only | Stripped all Cyrillic chars; missed Uzbek wake/stop words (`"to'xta"`, `"тўхта"`, `"жарвис"`) | Unicode-aware `norm()` (`\p{L}\p{N}'`), added Uzbek/Russian wake & stop triggers and Uzbek continuation words |
| `src/lib/tts.ts` | `candidateVoices()` filtered `/^en/i` only; `u.lang` defaulted to `'en-GB'` | Assumed English voice; no Uzbek voice detection | Detects real `/^uz/i` voices, exposes `uzbekVoiceAvailable` + `voiceNote` + `lastLatencyMs`, never claims English supports Uzbek |
| `bridge/server.mjs` | `SYSTEM_PROMPT` was British-English-only; `/stt` hardcoded ElevenLabs `scribe_v1` with no `language=uz` | No Uzbek-native reasoning; no Groq Whisper gate; no clear Uzbek blocker | Switched default to `buildUzbekSystemPrompt()` (`uz-Latn`), routed `/stt` through `SpeechService` forcing `language=uz` |
| `bridge/ai/orchestrator.mjs` | `detectIntent()` matched English keywords only | Missed `"Chrome'ni och"`, `"PDF fayllarni top"`, `"xotirasini tekshir"` | Wired `resolveLanguageTurn()` + `detectMultilingualIntent()` + Uzbek prompt builder |

---

## 2. Hardware & Local Speech Environment

Measured directly on this Windows machine:
- **CPU:** Intel Xeon E5-2686 v4 @ 2.30 GHz (**18 cores / 36 logical threads**)
- **RAM:** **63.84 GB total** (49.15 GB free)
- **Disk (`C:`):** **59.14 GB free**
- **Runtimes:** Node.js `v26.14.0`, Python `3.12` (`C:\Users\VAKSINA\AppData\Local\Programs\Python\Python312\python.exe`)
- **Runtime Dependencies:**
  - `@huggingface/transformers` **already present** in `node_modules` (transitive via `kokoro-js`) — reported as `localRuntimePresent: true`.
  - `gapiring` npm package: **not installed** (`GAPIRING=False`).

---

## 3. New Uzbek Language Core (`bridge/language/`)

All 8 centralized modules created and wired:
- [language-profile.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-profile.mjs) — `JARVIS_DEFAULT_LANGUAGE=uz-Latn`, `JARVIS_OUTPUT_LANGUAGE=uz-Latn`, `JARVIS_ALLOW_LANGUAGE_SWITCH=true`, `SUPPORTED_LANGUAGES`, speech config (`GROQ_STT_ENABLED=false`, `GROQ_STT_MODEL=whisper-large-v3`, `persistAudio=false`).
- [terminology-dictionary.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/terminology-dictionary.mjs) — protected product/app/tech terms (`Chrome`, `Excel`, `Antigravity`, `JARVIS`, `PDF`, `OpenRouter`, `Groq`, `Gemini`, `Ollama`, etc.), Uzbek/Russian/English markers, and ASR spelling variants (`hrom` → `Chrome`, `eksil` → `Excel`, `ishstoli` → `ish stoli`).
- [uzbek-transliteration.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/uzbek-transliteration.mjs) — controlled Latin ↔ Cyrillic converter protecting URLs, file paths, emails, backticked code, and product names.
- [uzbek-normalizer.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/uzbek-normalizer.mjs) — canonicalizes Uzbek apostrophe glyphs while preserving identifiers, paths, URLs, numbers, and dates.
- [text-normalizer.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/text-normalizer.mjs) — TTS speech cleaning (strips markdown before apostrophe normalization so `` `ok` `` → `ok`, not `'ok'`) + `computeWER()` and `computeCER()`.
- [language-detection.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-detection.mjs) — deterministic classifier for `uz-Latn`, `uz-Cyrl`, `uz-ru`, `uz-en`, `ru`, `en` with script ratios, confidence, and tech terms.
- [language-router.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) — explicit switch detection (`"inglizcha gapir"`, `"кириллчада ёз"`, `"o'zbekcha javob ber"`) and direct multilingual intent routing (no English intermediate translation).
- [uzbek-prompt.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/uzbek-prompt.mjs) — dedicated Uzbek-native system prompts (`uz-Latn` default, `uz-Cyrl`, `en`) shared across OpenRouter, Groq, Gemini, Ollama Local, and Ollama Cloud.

---

## 4. STT & TTS Model Audit and Actual Status

### Speech-to-Text (STT)

| Option | Status | Key Facts & Blockers |
|---|---|---|
| **Local Priority:** `navai-uz/whisper-base-uzbek` | **NOT CACHED** | Apache 2.0, ~74M params, trained on 753h human-transcribed Uzbek (~18.45 Macro WER on HF benchmarks). `@huggingface/transformers` runtime exists, model weights NOT downloaded (no auto-download performed). |
| **Local Alt:** `navai-uz/whisper-medium-uzbek` | **NOT CACHED** | Apache 2.0, ~769M params, 753h corpus (~9.73 Macro WER). Easily fits on 64 GB RAM / 18-core Xeon CPU once opted in. |
| **Cloud Fallback:** Groq Whisper (`whisper-large-v3`) | **DISABLED BY DEFAULT** | Uses `https://api.groq.com/openai/v1/audio/transcriptions` (NOT `/translations`) with `language=uz`. `GROQ_API_KEY` present (`configured: true`), `GROQ_STT_ENABLED=false` (`ready: false`) until pricing/quota verified. Mocked unit test PASS. |
| **Optional:** ElevenLabs Scribe (`scribe_v1`) | **NOT CONFIGURED** | `ELEVENLABS_API_KEY` not set. When configured, sends `language_code=uz`. |
| **Browser Fallback:** `SpeechRecognition` | **WIRED (`uz-UZ`)** | Language fixed from hardcoded `en-GB` to `uz-UZ`. Live Uzbek accuracy NOT TESTED. |

### Text-to-Speech (TTS)

| Option | Status | Key Facts & Blockers |
|---|---|---|
| **Local Priority:** Gapiring Edge v2 (`islomov/gapi-uz-gapiring-v2`) | **NOT INSTALLED** | ~110M params (~117 MB), CPU/WASM JS package (`npm install gapiring`), `Gapiring.load({ model: "edge" })`, `tts.stream(text, { voice: "f1" \| "m1", role: "assistant" })`, 24 kHz Float32 mono streaming, native English tech/brand pronunciation. Not installed automatically. |
| **Optional Cloud:** ElevenLabs | **NOT CONFIGURED** | Optional env vars `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID` supported. |
| **Browser Fallback:** `speechSynthesis` | **WIRED (HONEST CHECK)** | Checks `/^uz/i` installed voices; never pretends an English voice supports Uzbek. Exposes `uzbekVoiceAvailable` in Diagnostics. |

### Audio Privacy & Latency Infrastructure
- **In-memory buffering only** (`persistAudio: false`); no permanent microphone recordings stored.
- **LRU TTS audio cache** (`AudioCache`: bounded entries & bytes) implemented and unit-tested.
- **Opt-in live mic evaluation script:** [scripts/eval-uzbek-mic.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/eval-uzbek-mic.mjs) refuses cloud uploads without explicit `--allow-cloud` consent and computes local WER/CER.

---

## 5. 60-Case Uzbek Evaluation Dataset Results

Dataset: [test/fixtures/uzbek-eval-dataset.json](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/fixtures/uzbek-eval-dataset.json) (**60 cases** across everyday, conversational, Windows, browser, tech, products, dates/numbers, Cyrillic, Uzbek+Russian, Uzbek+English, multi-step, ambiguous, language switch).

| Metric | Result | Target | Notes |
|---|---|---|---|
| **Command Intent Accuracy** | **`51 / 60` (85.0%)** | ≥ 85% | Real misses logged honestly (e.g. `#19` `"skrinshotini"`, `#31` `"o'qib ber"`, `#48` `"проверь"`, `#49` `"покажи"`, `#51` `"config faylini"`). |
| **Language Detection Accuracy** | **`54 / 60` (90.0%)** | ≥ 85% | Real misses: `#19` (`skrinshotini`), `#30` (`WebSocket`), `#43`/`#46` (Cyrillic+English tech), `#47` (tri-lingual), `#49` (Cyrillic Russian-heavy). |
| **Entity / Name Preservation** | **`56 / 57` (98.2%)** | ≥ 98% | Only diff: case sensitivity on `"Workspace"` vs `"workspace"` (`#54`). |
| **Live Audio WER / CER** | **NOT TESTED** | — | Pending local Whisper weights or user opt-in audio recording. |
| **Live TTS Pronunciation Quality** | **NOT TESTED** | — | Pending `gapiring` install or Uzbek voice. |
| **End-to-End Voice Latency** | **NOT TESTED** | — | Diagnostics now tracks `lastSttLatencyMs` & `lastTtsLatencyMs`. |

---

## 6. Verification Results (Tests & Build)

| Check | Status | Evidence |
|---|---|---|
| `node scripts/eval-uzbek-mic.mjs` (readiness, no upload) | **PASS** | Reported honest STT/TTS blockers, `localRuntimePresent: true`, `groqFallback.enabled: false`, zero uploads. |
| `test/uzbek-intelligence.test.mjs` | **PASS** | `8/8` passed (config defaults, normalization, Latin↔Cyrillic entity protection, WER/CER, 60-case eval, router & Uzbek prompt, Groq STT guard/endpoint/`language=uz`/cache, orchestrator memory continuity across `openrouter` → `groq`). |
| Full regression suite (`node --test`) | **PASS** | `69` tests: **`68` passed, `0` failed, `1` skipped** (WSL-only), `duration_ms: 17360.3`. |
| Production build (`npm.cmd run build`) | **PASS** | `tsc -b && vite build` → `✓ built in 1.76s` (616 modules transformed). |
| Live Bridge endpoints (`/language`, `/speech/status`, Uzbek prompt) | **NOT TESTED LIVE** | Existing Bridge process (`127.0.0.1:8787`, PID `14464`) was left untouched; restart it when ready to serve the new endpoints and Uzbek default prompt. |
| Live Uzbek microphone E2E & Uzbek audio output | **NOT TESTED** | Requires installing/caching `navai-uz/whisper-base-uzbek` (or opting into `GROQ_STT_ENABLED=true`) and installing `gapiring`. |

---

## 7. Changed / Added Files

- **New (`bridge/language/`):** `language-profile.mjs`, `terminology-dictionary.mjs`, `uzbek-transliteration.mjs`, `uzbek-normalizer.mjs`, `text-normalizer.mjs`, `language-detection.mjs`, `language-router.mjs`, `uzbek-prompt.mjs`
- **New (`bridge/speech/`):** `speech-service.mjs`
- **New (Frontend):** `src/lib/i18n.ts`
- **New (Tests / Eval):** `test/fixtures/uzbek-eval-dataset.json`, `test/uzbek-intelligence.test.mjs`, `scripts/eval-uzbek-mic.mjs`
- **Updated (Backend):** `bridge/ai/orchestrator.mjs`, `bridge/brain.mjs`, `bridge/server.mjs`, `.env.example`
- **Updated (Frontend):** `src/store.ts`, `src/lib/capabilities.ts`, `src/lib/bridge.ts`, `src/lib/brain.ts`, `src/lib/voice.ts`, `src/lib/tts.ts`, `src/ui/Hud.tsx`, `src/ui/Diagnostics.tsx`, `src/App.tsx`

---

## 8. Remaining Blockers & Next Recommended Steps

1. **Local Uzbek TTS (`Gapiring Edge v2`):** Confirm permission to run `npm.cmd install gapiring` (~117 MB Edge v2 model asset on first load) and wire `Gapiring.load({ model: "edge" })` streaming playback inside `bridge/speech/` or browser WASM.
2. **Local Uzbek STT (`navai-uz/whisper-base-uzbek` or `whisper-medium-uzbek`):** Confirm permission to download/cache model weights (Apache 2.0) — OR verify Groq Whisper Free Tier quota before setting `GROQ_STT_ENABLED=true`.
3. **Restart Bridge & Live Test:** Restart the Bridge to load `/language`, `/speech/status`, `set_language`, and the Uzbek-native default system prompt, then run `scripts/eval-uzbek-mic.mjs` with real Uzbek voice recordings (including mixed Russian/English tech phrases).
4. **Tighten eval misses (next minor iteration):** Add Uzbek inflected forms (`skrinshotini`, `o'qib`, Russian inflections `проверь`/`покажи`) to `detectMultilingualIntent()` and `detectLanguage()` to lift intent/detection accuracy above 95%.
5. **Next Phase:** Once live Uzbek audio STT + TTS + E2E Uzbek Windows command execution pass with recorded evidence, Phase 2.1 can be marked **LIVE VERIFIED**.
