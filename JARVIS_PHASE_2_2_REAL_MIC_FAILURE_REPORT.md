# JARVIS Phase 2.2 — Real Microphone Failure Root Cause Report

- **Date:** 2026-12-24
- **Investigation Mode:** **STRICT READ-ONLY** (no source files modified, no services restarted, no models downloaded, `C:` only)
- **Status:** **ROOT CAUSE IDENTIFIED — STOPPED PENDING APPROVAL TO APPLY 1-LINE CORS FIX**
- **Overall Phase 2.2 Status:** **PARTIALLY VERIFIED**

## 1. FIRST EXACT FAILING STAGE (PROVEN LIVE IN BROWSER)

**Stage:** **CORS Preflight (`OPTIONS http://127.0.0.1:8787/stt`)** — immediately after successful in-browser WAV encoding, before the `POST /stt` request ever reaches the Bridge.

### Exact Browser Console Error (Verbatim)
```text
Access to fetch at 'http://127.0.0.1:8787/stt' from origin 'http://localhost:5173/'
has been blocked by CORS policy:
Request header field x-jarvis-lang is not allowed by Access-Control-Allow-Headers in preflight response.
```

### Exact Code Root Cause
- **Client (`src/lib/voice.ts:465-472`):** sends custom header `'x-jarvis-lang': langTag.startsWith('en') ? 'en' : 'uz'` on cross-origin `POST http://127.0.0.1:8787/stt`.
- **Server (`bridge/server.mjs:725-733`):** `corsFor(req)` only allows `content-type`:
  ```js
  function corsFor(req) {
    const origin = req.headers.origin
    const headers = { vary: 'origin' }
    if (origin) {
      headers['access-control-allow-origin'] = origin
      headers['access-control-allow-headers'] = 'content-type'
    }
    return headers
  }
  ```
- **Why automated tests missed it:** Node.js `fetch()` (used in `node --test` and `verify-phase-2-2.mjs`) does **not** enforce browser CORS preflight checks. Real Chromium/Edge **does** send `OPTIONS` preflight when a custom header (`x-jarvis-lang`) is attached on `localhost:5173` → `127.0.0.1:8787`.

## 2. Live Stage-by-Stage Pipeline Trace (Observed in Browser Subagent at `http://localhost:5173/`)

| Stage | Reached? | Observed Evidence | Status |
|---|---|---|---|
| 1. Microphone (`getMic`) | **YES** | `mikrofon oqimi: ishlamoqda` | **PASS** |
| 2. MediaStream / AudioContext | **YES** | Live audio energy animated orb & started segment | **PASS** |
| 3. VAD (`src/lib/vad.ts`) | **YES** | `segmentlar: 1` | **PASS** |
| 4. Recording start / stop | **YES** | `xomashyo audio: audio/webm;codecs=opus · 16718 B · 1065ms` | **PASS** |
| 5. In-browser WebM → PCM WAV | **YES** | `WAV audio: 32684 B · 16000Hz/1ch · 1.02s` | **PASS** |
| 6. Browser `OPTIONS /stt` preflight | **FAIL** | Blocked by CORS (`x-jarvis-lang` not in `Access-Control-Allow-Headers`) | **FAIL (FIRST BLOCKER)** |
| 7. Bridge `POST /stt` | **NOT REACHED** | `HTTP holati: —`, Bridge `sttRequests: 0`, HUD error `Failed to fetch` | **BLOCKED** |
| 8. Local Whisper (`navai-uz/whisper-base-uzbek`) | **NOT REACHED** | Ready in `/speech/status`, never invoked by browser | **NOT REACHED** |
| 9. Transcript / Language Resolver / Orchestrator | **NOT REACHED** | `oxirgi eshitilgan: — hali yo'q` | **NOT REACHED** |
| 10. Response / Local Gapiring TTS | **NOT REACHED** | `ttsRequests: 0` on live Bridge (`PID 2464`) | **NOT REACHED** |

*Note:* Browser evidence screenshot (host-verified): `C:\Users\VAKSINA\.gemini\antigravity\brain\39acc7c0-9af9-4315-8c6a-7f9a074eb02f\browser_evidence\6ac4ba71-c780-411b-abf2-bbb088d78faf\final_step_8.png`.
Also note this was a **read-only browser inspection** (not a real human speaking `"Assalomu alaykum, JARVIS. Kompyuterimning xotirasini tekshir."`), so **physical human speech E2E remains `NEEDS REAL-WORLD TEST`**.

## 3. Task 1 — Live Frontend State Verification

| Check | Result |
|---|---|
| Is the newly localized build loaded at `http://localhost:5173/`? | **YES** — Initial button: `ISHGA TUSHIRISH`; Boot log: Uzbek; Dormant status: `KUTISH — “JARVIS” yoki “Salom JARVIS” deng`; Suggestions: `"Antigravity dasturini och va VaksinaMed loyihasini top"` / `"Men hozir bandman, keyingi buyruqni kut"` |
| Is the `🎤 MIK` Push-to-Talk button rendered? | **YES** (`button "Gapirish (uyg'otish so'zisiz)": 🎤 MIK` in bottom command bar) |
| Is the `D` Diagnostics panel accessible? | **YES** (`DIAGNOSTIKA · yopish uchun D`, showing real `local-whisper`, `gapiring-edge-v2`, `tayyor`, and full mic pipeline telemetry) |
| Does `"summarise what's in my inbox"` or `"KUTISH — 'HEY JARVIS' DENG"` exist in `src/` or `dist/` or live Vite? | **NO** — `0` matches in `src/`, `dist/`, and live Vite responses (`Cache-Control: no-cache`, `PID 13420`). The owner's earlier tab showing those strings was a **stale browser tab** opened prior to the Phase 2.2 localization edits |
| Does Push-to-Talk bypass wake-word gating? | **YES (by code)** — `handlePushToTalk()` calls `listen(AWAIT_SPEECH_MS)` (`phase='listening'`, `mode='command'`), bypassing `WAKE.test()`. However, until CORS is fixed, `POST /stt` still fails in BOTH wake-word and Push-to-Talk modes |
| Secondary UI polish issue seen in screenshot | Red error banner (`Ovozni matnga aylantirishda xatolik yuz berdi. Failed to fetch`) overlaps visually with the rotating suggestion text (`masalan "Men hozir bandman..."`) at bottom center |

## 4. Exact Minimal Fix Required (NOT APPLIED — Awaiting Approval)
In `bridge/server.mjs:730`, update:
```js
headers['access-control-allow-headers'] = 'content-type, x-jarvis-lang'
```
(And optionally consider `content-type, x-jarvis-lang, x-jarvis-language` and exposing response headers if ever needed via `access-control-expose-headers`, plus hiding `<Suggestions />` while `error` is visible so the banner never overlaps.)

After applying that fix and restarting ONLY the Bridge (`PID 2464`):
1. Hard-refresh the owner's browser tab (`Ctrl+Shift+R` on `http://localhost:5173/`).
2. Click **`🎤 MIK`** (or press `Space`) and speak:
   `"Assalomu alaykum, JARVIS. Kompyuterimning xotirasini tekshir."`
3. Verify `HTTP holati: 200 · local-whisper`, accurate transcript, `intent = system_inspect`, live RAM readout, Uzbek text reply, and Gapiring Edge v2 audio playback.

## 5. Security & Constraints Verified
- Zero source files modified; zero services restarted (`Bridge PID 2464`, `Vite PID 13420` untouched).
- `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, no cloud audio uploads, no Whisper Medium download.
- `C:` drive only (`D:` and `E:` untouched).
