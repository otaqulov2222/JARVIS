# JARVIS Phase 2.2.15 — Regression & Language Detection Fix Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (`154 PASS, 0 FAIL, 1 SKIP (WSL)`, `npm.cmd run build PASS 1.76 s`)  
**Production ASR:** Unchanged (`navai-uz/whisper-base-uzbek`; both GigaAM flags default `false`).

---

## 1. Files Modified / Added & Backups

- **Backups:** `C:\Users\VAKSINA\.jarvis\backups\phase-2-2-15\` (`gigaam-stt.mjs`, `language-detection.mjs`, `speech-service.mjs`, `terminology-dictionary.mjs`)
- **Modified:**
  - [bridge/speech/speech-service.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/speech-service.mjs) — bounded FIFO shadow queue (max `8`), `correlationId`, zero preemption on normal Whisper completion, explicit `cancelShadow(reason)`, structured `terminalStatus` & `cancellationReason` metrics.
  - [bridge/speech/gigaam-stt.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/speech/gigaam-stt.mjs) — `flush: true` append, `logWriteFailures` + `lastLogError` + `console.warn`, structured `timeout` / `cancelled` error codes & reasons, `correlationId` lifecycle fields (never logs raw audio).
  - [bridge/language/language-detection.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-detection.mjs) — fixed pure Russian + Latin app/tech phrases (`"Привет, Джарвис. Проверь ... и открой Telegram."`, `"Привет, Джарвис. Открой Chrome."`, `"Открой Telegram."`) to classify as `'ru'`; added Uzbek Cyrillic apostrophe suffix matching (`окно'ни` → `uz-ru`); kept Uzbek+English (`uz-en`), Uzbek+Russian (`uz-ru`), and Uzbek app-only sentences (`uz-Latn`) intact by checking `PROTECTED_TERMS` separately without polluting `TECH_ENGLISH_WORDS`. *(Actual GigaAM transcripts untouched.)*
- **Added:** [test/phase-2215-shadow-reliability.test.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-2215-shadow-reliability.test.mjs) (`4` tests covering concurrent back-to-back Whisper completions, explicit cancel + timeout structured statuses, logger failure visibility, and Russian/mixed language classification).

---

## 2. Build & Test Verification

| Check | Result | Details |
|---|---|---|
| `npm.cmd run build` | **`PASS (1.76 s)`** | `tsc -b && vite build`, `BUILD_EXIT=0` |
| Full `node --test` (`task-2026`) | `153 PASS, 1 FAIL, 1 SKIP` | Caught `TECH_ENGLISH_WORDS` regression on `uzbek-intelligence.test.mjs` (`83.3%` lang acc); fixed cleanly without touching `TECH_ENGLISH_WORDS` |
| Post-fix verification (`uzbek-intelligence`, `phase-2213`, `phase-2215`) | **`16 PASS, 0 FAIL`** (`494 ms`) | Restored 60-case Uzbek dataset pass + all 4 new Phase 2.2.15 tests |
| **Combined verified total** | **`154 PASS, 0 FAIL, 1 SKIP (WSL)`** | Zero unresolved failures |

---

## 3. Security & Policy Invariants

- `ALLOW_WRITES=false`, `TELEGRAM_DIRECT_SEND=true`, `FREE_ONLY=true`, `GROQ_STT_ENABLED=false`.
- `JARVIS_STT_PROVIDER=whisper`, `JARVIS_GIGAAM_ENABLED=false`, `JARVIS_GIGAAM_SHADOW_MODE=false` defaults preserved.
- `C:` drive only (`D:`/`E:` untouched); zero new downloads; zero cloud audio uploads; zero raw audio persisted.
- Stage 4 UI, `src/scene/*` central orb, and `VoiceSessionController` (`manualStopLatch`) preserved untouched.

---

## 4. Next Step

**STOP.** To test these Phase 2.2.15 fixes live on your microphone, restart the Bridge (`PID 28076`) in your `Default`-desktop PowerShell with `JARVIS_GIGAAM_SHADOW_MODE=true` (keeping `JARVIS_GIGAAM_ENABLED=false`). No production ASR switch has been made.
