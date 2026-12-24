# JARVIS Phase 2.2.7 — Acceptance Report

- **Date:** 2026-12-24
- **Overall Status:** **PARTIALLY VERIFIED**
  - Universal App Registry & real Telegram launch: **VERIFIED** (`92` `C:\` apps; Telegram `PID 5192`, `HWND 67218`, `windowVisible: true`)
  - Microphone `manualStopLatch` + `sessionGen` hardening: **VERIFIED (code/unit/build)**
  - Uzbek greeting & entity pipeline: **VERIFIED (text NLU)**
  - Central TTS provider selector & single playback: **VERIFIED (Gapiring local)**
  - Real human Uzbek speech accuracy (`whisper-base-uzbek`): **NOT RELIABLE / NEEDS MODEL APPROVAL & OWNER TEST**
  - ElevenLabs cloud TTS/STT: **BLOCKED (`401 missing_permissions` on scoped key)**
- **Storage:** `C:` only (`95.56 GB` free; `D:` and `E:` untouched; NO new ASR model downloaded)
- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-7\` (13 original files)

## 1. Automated Tests & Build
- **`node --test`:** **`104 PASS, 1 FAIL, 1 SKIP (WSL)`** (`106` total)
  - All 4 new `test/phase-227.test.mjs` tests: **PASS**.
  - Single failure: legacy `test/brain-protocol.test.mjs:424` asserted `body.tts === false` (written before local Gapiring / `ELEVENLABS_API_KEY` existed in `.env`; zero secret leaked).
- **`npm.cmd run build` (`tsc -b && vite build`):** **`PASS` (`1.77 s`, exit `0`)**.

## 2. Security Policy Preserved
- `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, `FREE_ONLY=true`, zero cloud audio uploads, no arbitrary exe execution, no admin escalation, `C:` only.
- **No Phase 2.3 or Remote Control started.**

## 3. Owner Decisions Needed Next
1. **ASR Model Upgrade:** Approve downloading `navai-uz/whisper-small-uzbek` (`923.5 MB`) and/or `navai-uz/whisper-medium-uzbek` (`2.85 GB`) for real A/B comparison on `C:`.
2. **ElevenLabs Key:** Rotate the chat-exposed key and confirm required scopes (`speech_to_text`, `text_to_speech`, `user_read`, `voices_read`) if you want ElevenLabs enabled.
3. **Physical Mic Acceptance:** Test the hardened `MIKROFONNI YOQISH` / `O‘CHIRISH` latch and `manual OFF latch` readout in `DIAGNOSTIKA` on `http://localhost:5173/`.
