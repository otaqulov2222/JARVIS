# JARVIS Phase 2.2.14 — Real Microphone GigaAM Shadow Validation Report

**Date:** 2026-12-24  
**Status:** **`NEEDS OWNER MICROPHONE SESSION`** *(infrastructure, cancellation hardening, and safety invariants **`VERIFIED`**; real human microphone utterances recorded so far: **`0`**)*

> **Honesty invariant:** I cannot speak or record human speech on the owner's behalf. No synthetic TTS audio is counted as human-microphone validation, and no WER/CER is fabricated without owner-confirmed reference transcripts.

---

## 1. Current Live Service State

- **Active Bridge:** `PID 12972` (started `2026-12-24 12:21:28`, **before** Phase 2.2.13)
  - `ok: true`, `stt: true`, `tts: true`, `sttEngine: local-whisper`, `ttsEngine: gapiring-edge-v2`
  - `hasGigaamField: false` (must be restarted in the owner's unlocked `Default`-desktop PowerShell with shadow flags to capture real mic comparisons!)
- **Active Vite Frontend:** `http://localhost:5173/` (`HTTP 200`)
- **Existing `shadow-comparisons.jsonl`:** **`3`** lines — ALL marked `sourceType: "SYNTHETIC_TEST_ONLY"` (from Phase 2.2.13). **Real human entries: `0`.**
- **Permissions (`GET /permissions`):** `allowWrites: false`, `freeOnly: true`, `groqSttEnabled: false`, `standingT1Apps: true`, `telegramDirectSend: true`.

---

## 2. Exact Next Step for Owner Real-Microphone Shadow Session

In your **normal interactive `Default`-desktop PowerShell** (stopping only `PID 12972`):

```powershell
Stop-Process -Id 12972 -Force -ErrorAction SilentlyContinue
Set-Location 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
$env:JARVIS_STT_PROVIDER = 'whisper'
$env:JARVIS_GIGAAM_ENABLED = 'false'
$env:JARVIS_GIGAAM_SHADOW_MODE = 'true'
node bridge/server.mjs
```

1. Reload `http://localhost:5173` and click **`MIK`** ON.
2. Speak **10–15 natural non-sensitive commands** (Uzbek Latin, Russian, English, app names like `Telegram` / `Chrome` / `Cursor`, ordinary office noise).
3. Click **`MIK`** OFF (verify no late reactivation).
4. Reply **`"tayyor"`** with the phrases you spoke — I will immediately read `C:\Users\VAKSINA\.jarvis\voice-benchmark\shadow-comparisons.jsonl`, compute exact Whisper vs GigaAM metrics against your confirmed ground truth, **restore both GigaAM flags to `false`**, and update all 3 Phase 2.2.14 reports!

---

## 3. Separate Synthetic Baseline (NOT Human Speech)

Phase 2.2.13 `SYNTHETIC_TEST_ONLY` pipeline check (for reference only, separate from human validation):
- `uz_command.wav`: Whisper `1,060 ms` | GigaAM `727 ms` (`Telegramni och va kompyuterimning xotirasini tekshir.`)
- `ru_command.wav`: Whisper `1,236 ms` | GigaAM `987 ms` (`Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram.`)
- `en_command.wav`: Whisper `1,308 ms` | GigaAM `908 ms` (`Hello, Jarvis, please check my computer memory and open Chrome browser.`)
- Warm-up load (separate from warm inference): **`1,906 ms`**; Peak RSS: **`4,854.9 MB`**.
