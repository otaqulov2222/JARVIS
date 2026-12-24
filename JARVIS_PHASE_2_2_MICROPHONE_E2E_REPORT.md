# JARVIS Phase 2.2 — Microphone E2E Status & Owner Test Protocol

- **Date:** 2026-12-23 / 2026-12-24
- **Physical Microphone E2E Status:** **NEEDS REAL-WORLD TEST** *(NOT claimed as passed until owner executes it in the browser)*
- **Overall Phase 2.2 Status:** **PARTIALLY VERIFIED**

## 1. Separated Evidence Summary

### A. Automated Tests (`node --test` + `npm.cmd run build`)
- **Result:** **93 PASS, 0 FAIL, 1 SKIP (WSL)** (`94` total, `17.54 s`).
- **Build:** `tsc -b && vite build` → **PASS (`2.01 s`, exit `0`)**.
- **6 Owner Test Utterances through `resolveLanguageTurn` (text NLU routing):**

| # | Utterance | Intent | Entities | Params | Output Lang | Confidence |
|---|---|---|---|---|---|---|
| 1 | `Assalomu alaykum, JARVIS.` | `conversation` | `JARVIS` | `{}` | `uz-Latn` | `0.92` |
| 2 | `Kompyuterimning xotirasini tekshir.` | `system_inspect` | `[]` | `{}` | `uz-Latn` | `0.92` |
| 3 | `JARVIS, Chrome dasturini och.` | `open_resource` | `JARVIS`, `Chrome` | `app=Chrome` | `uz-Latn` | `0.92` |
| 4 | `Antigravity dasturini och va VaksinaMed loyihasini top.` | `file_lookup` | `Antigravity`, `VaksinaMed` | `app=Antigravity`, `project=VaksinaMed` | `uz-Latn` | `0.92` |
| 5 | `Menga bugungi ob-havo haqida ma'lumot ber.` | `conversation` | `[]` | `{}` | `uz-Latn` | `0.92` |
| 6 | `Men hozir bandman, keyingi buyruqni kut.` | `conversation` | `[]` | `{}` | `uz-Latn` | `0.92` |

### B. Live HTTP / STT / TTS Evidence
- Bridge (`127.0.0.1:8787`): `health=200`, `allowWrites=false`, `groqEnabled=false`, `sttProvider=local-whisper` (`navai-uz/whisper-base-uzbek`), `ttsProvider=gapiring-edge-v2` (`islomov/gapi-uz-gapiring-v2`).
- Live `POST /stt` (`uzbek-m1.wav`): `HTTP 200`, `latencyMs=1249 ms`, offline transcript `"assalomu aleykum men janriy aytsa yordamchisiman sizga qanday yordam bera olaman"`.
- Live `POST /stt` (raw WebM/Opus): `HTTP 415 unsupported_format` (zero cloud fallback).
- Live `POST /tts` & `POST /tts/stream`: `24 kHz` mono WAV (`m1`/`f1`), `10` streamed PCM chunks, non-blocking abort in **`215–253 ms`**.
- **Pre-fix browser STT telemetry:** `sttRequests: 1` (only automated script — browser mic never reached `/stt`).

### C. Physical Microphone Test Status
- **Status:** **`NEEDS REAL-WORLD TEST`**
- **Unresolved Limitations:**
  - Whisper Base (`navai-uz/whisper-base-uzbek`) misrecognizes some Uzbek brand/wake words (e.g., `"JARVIS"` → `"janriy aytsa"`, `"Chrome"` → `"kromi"`). Whisper Medium (`2.85 GB`) is **NOT downloaded** (awaits separate approval).
  - `antigravity` and `telegram` remain outside `APPROVED_WINDOWS_APPS` (will not auto-launch).
  - Browser `MediaRecorder` → `AudioContext.decodeAudioData()` requires real interactive owner verification.

## 2. Exact Owner Manual Acceptance Checklist
1. Open `http://localhost:5173/` and hard-refresh (`Ctrl+Shift+R`).
2. Confirm the start screen is **Uzbek Latin** (`ISHGA TUSHIRISH`), click it, and allow microphone permission.
3. Press **`D`** to open Diagnostics and verify:
   - `STT modeli`: `local-whisper · navai-uz/whisper-base-uzbek`
   - `TTS modeli`: `gapiring-edge-v2 · islomov/gapi-uz-gapiring-v2`
   - `o'zbekcha ovoz`: `tayyor`
   - `bosqich`: `mic_open` (or `vad_started` when speaking)
4. Test **Push-to-Talk** (`🎤 MIK` button or `Space`) AND **Wake-word** mode (`"JARVIS"` / `"Salom JARVIS"`) with these 6 exact utterances:
   1. `"Assalomu alaykum, JARVIS."`
   2. `"Kompyuterimning xotirasini tekshir."`
   3. `"JARVIS, Chrome dasturini och."`
   4. `"Antigravity dasturini och va VaksinaMed loyihasini top."`
   5. `"Menga bugungi ob-havo haqida ma'lumot ber."`
   6. `"Men hozir bandman, keyingi buyruqni kut."`
5. Record from Diagnostics for each attempt:
   - `bosqich` (`wav_encoded` → `stt_posted` → `stt_responded` → `forwarded_to_ai`)
   - `xomashyo audio` (MIME, bytes, ms)
   - `WAV audio` (bytes, `16000Hz/1ch`, duration)
   - `HTTP holati` (`200 · local-whisper` or exact error code)
   - `oxirgi eshitilgan` (exact raw transcript)
   - Whether JARVIS replied in Uzbek text AND spoke via Gapiring Edge v2.
6. Share those results (or any error shown) to verify or diagnose further before promoting Phase 2.2 from **PARTIALLY VERIFIED**.
