# JARVIS Phase 2.2.13 — Rollback & Recovery Procedure

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (instant flag rollback + file backup rollback; Whisper Base, Small, Medium preserved untouched)

---

## 1. Instant Zero-Code Rollback (Feature Flags)

Because GigaAM v2 sits strictly behind disabled-by-default flags:

| Target State | Environment Variables |
|---|---|
| **Production Whisper Base only (DEFAULT)** | `JARVIS_STT_PROVIDER=whisper` · `JARVIS_GIGAAM_ENABLED=false` · `JARVIS_GIGAAM_SHADOW_MODE=false` |
| **Shadow Comparison Mode (safe opt-in)** | `JARVIS_STT_PROVIDER=whisper` · `JARVIS_GIGAAM_ENABLED=false` · `JARVIS_GIGAAM_SHADOW_MODE=true` |
| **Rollback from GigaAM to Whisper Base** | Set `JARVIS_GIGAAM_ENABLED=false` and `JARVIS_STT_PROVIDER=whisper`, then restart ONLY the JARVIS Bridge |

Restarting the Bridge terminates `gigaam_worker.py` immediately via `SpeechService.stop()` (`shutdown` message + `kill()`), freeing **`~4.75 GB` RAM** right away.

---

## 2. File-Level Backup Rollback

Pre-Phase-2.2.13 originals are backed up at:
`C:\Users\VAKSINA\.jarvis\backups\phase-2-2-13\`
- `language-profile.mjs`
- `speech-service.mjs`
- `server.mjs`

Restore command (PowerShell):
```powershell
$bak = 'C:\Users\VAKSINA\.jarvis\backups\phase-2-2-13'
$root = 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
Copy-Item "$bak\language-profile.mjs" "$root\bridge\language\language-profile.mjs" -Force
Copy-Item "$bak\speech-service.mjs" "$root\bridge\speech\speech-service.mjs" -Force
Copy-Item "$bak\server.mjs" "$root\bridge\server.mjs" -Force
```

---

## 3. Preserved Original Models (Untouched on `C:`)

- `C:\Users\VAKSINA\.jarvis\models\whisper-base-uzbek\` (`278.8 MB`)
- `C:\Users\VAKSINA\.jarvis\models\whisper-small-uzbek\` (`924.0 MB`)
- `C:\Users\VAKSINA\.jarvis\models\whisper-medium-uzbek\` (`2,915.8 MB`)
- `C:\Users\VAKSINA\.jarvis\venv-voice\`

*(If you ever wish to reclaim `2.76 GB` from GigaAM, simply remove `venv-gigaam\`, `models\gigaam-v2\`, `models\hf-gigaam\`, and `cache\pip-gigaam\` — zero impact on Whisper Base or production!)*
