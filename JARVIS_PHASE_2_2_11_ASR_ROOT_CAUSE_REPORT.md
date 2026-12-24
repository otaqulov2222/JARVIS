# JARVIS Phase 2.2.11 — ASR & Runtime Root Cause Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (root causes identified with exact source lines and fixed safely; zero unauthorized downloads or visual redesign changes)  
**Scope:** Read-only production ASR audit + safe source-code fixes. Stage 4 UI & `src/scene/*` untouched.

---

## 1. Executive Summary of Root Causes Found

Every symptom reported by the owner traced to **5 distinct, verified root causes** (never mixed together):

| # | Symptom | Exact Root Cause | Source Location | Fix Status |
|---|---|---|---|---|
| **1** | Russian/English utterances forced to decode as Uzbek | `language="uz"` hardcoded in Python Whisper decoder, Node config, frontend header, `/stt`, and Groq fallback | [whisper_worker.py](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/whisper_worker.py), [language-profile.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-profile.mjs), [voice.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/voice.ts), [server.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs), [speech-service.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/speech-service.mjs) | **`VERIFIED`** (source fixed; Bridge restart needed to load live) |
| **2** | Severely corrupted Uzbek transcripts | Active model is `navai-uz/whisper-base-uzbek` (`278.8 MB`, `~74M` params); `whisper_worker.py` also hardcoded `"navai-uz/whisper-base-uzbek"` in telemetry even when loading Small/Medium | `bridge/speech/whisper_worker.py:181,238,273` | **`NEEDS MODEL APPROVAL`** (label fixed; stronger model awaits approval) |
| **3** | Repeated approval prompt for `win_focus_window` | `win_focus_window` registered with `risk: 'medium'` and **no** `resolvePolicy` / `T1_STANDING` tier, ignoring `standingT1Apps=true` | [tool-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs) | **`VERIFIED`** (source fixed; `T1_STANDING` for verified `T1` apps, explicit prompt retained for unknown/T3) |
| **4** | `"no free AI provider available"` error | `ModelRouter.chat()` called `health.recordFailure()` **before** checking `err.code === ERROR_CODES.CANCELLED`, poisoning live circuits (`openrouter: half-open/cancelled`, `gemini: half-open/cancelled` observed live on `/providers`) | [model-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/model-router.mjs) | **`VERIFIED`** (source fixed + unit tested) |
| **5** | Zero real-world speech evidence to pick production ASR | `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json` contains `[]` (`0` real human recordings) | `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\` | **`NEEDS OWNER RECORDING`** |

---

## 2. Detailed Production Pipeline Trace

```text
Browser Microphone (48 kHz mono Realtek ALC897 — HARDWARE LIMITED)
  → WebM/Opus → in-memory 16 kHz mono PCM WAV conversion
  → src/lib/voice.ts POST /stt
       BEFORE: 'x-jarvis-lang': langTag.startsWith('en') ? 'en' : 'uz'  (UI language forced ASR!)
       AFTER:  'x-jarvis-lang': 'auto'
  → bridge/server.mjs POST /stt
       BEFORE: defaulted to 'uz', dropped 'ru' and 'auto'
       AFTER:  accepts ['uz', 'ru', 'en', 'auto'], defaults to 'auto'
  → bridge/speech/speech-service.mjs
       BEFORE: forced langTag = 'en' | 'uz' (Groq & local)
       AFTER:  passes null for 'auto', explicit 'uz'|'ru'|'en' only when explicitly requested
  → bridge/speech/local-whisper-stt.mjs → whisper_worker.py
       BEFORE: forced_ids = processor.get_decoder_prompt_ids(language="uz", task="transcribe")
       AFTER:  gen_kwargs["forced_decoder_ids"] = None, gen_kwargs["language"] = None
               (verified all 3 local models have is_multilingual=true, 99 lang_to_id entries, empty forced_decoder_ids={})
  → Transcript quality gate (transcript-validator.mjs)
       Real avgLogProb (< -1.15), no_speech/too_short/clipped waveform checks, hallucination & loop rejection
  → Language router (language-router.mjs)
       Separates uiLanguage, inputLanguage, detectedSpeechLanguage, outputLanguage
```

---

## 3. Backups

All 10 original files were backed up before modification to:
`C:\Users\VAKSINA\.jarvis\backups\phase-2-2-11\`
(`whisper_worker.py`, `local-whisper-stt.mjs`, `speech-service.mjs`, `language-profile.mjs`, `language-detection.mjs`, `language-router.mjs`, `model-router.mjs`, `tool-registry.mjs`, `server.mjs`, `voice.ts`).
