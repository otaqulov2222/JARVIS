# JARVIS — Master Capability Gap Audit

**Date:** 2026-12-23  
**Project Root:** `C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Audit Mode:** **STRICT READ-ONLY** *(no files modified, no installs, no downloads, no restarts, no `.env` reads, `D:` and `E:` untouched, running services preserved: Vite PID `13168` on `5173`, Bridge PID `19900` on `8787`, `C:` free `57.63 GB`)*  
**Status Legend:** `VERIFIED` · `PARTIALLY VERIFIED` · `NEEDS REAL-WORLD TEST` · `NOT IMPLEMENTED` · `BLOCKED`

---

## 1. Executive Summary — Reality vs. Illusion

JARVIS currently has a **strong, secure foundation** (loopback Bridge, 24 policy-gated local tools, multi-provider free-only AI router, live-verified WPF UI Automation, offline Uzbek Edge v2 TTS + Whisper Base STT), **but it is NOT yet a reliable autonomous computer-use agent**.

### Critical Real-World Bugs Uncovered by Source Audit
1. **Browser-to-Local-Whisper Audio Format Mismatch (`BLOCKING` for live mic):**
   - `src/lib/vad.ts:87–99` captures compressed **`audio/webm;codecs=opus`** (or `ogg`/`mp4`) via `MediaRecorder` and POSTs it to `POST /stt` (`src/lib/voice.ts:453`).
   - `bridge/speech/speech-service.mjs` only routes audio to `localStt.transcribeWav()` when `mimeType.includes('wav') || buffer.slice(0,4) === 'RIFF'`.
   - **Impact:** Live microphone recordings from the browser **bypass local Whisper completely** and fail with `503 uzbek_stt_unavailable`! (Need in-browser 16 kHz PCM WAV encoder in `vad.ts` OR local `ffmpeg`/PyAV decoder in the worker.)
2. **Verification Illusion in `ToolRegistry` (`bridge/ai/tool-registry.mjs:197–200`):**
   - Any tool whose return object omits `verified` is logged as **`verified: true`** automatically.
   - `open_approved_url` (`tool-registry.mjs:623–629`) returns `{ opened: true, verified: true }` immediately after `spawn('cmd.exe', ['/c', 'start', ...]).unref()` without confirming Chrome/Edge actually opened the URL.
3. **Synchronous WASM TTS Blocks Event Loop (`bridge/speech/gapiring-tts.mjs`):**
   - Live evidence (`phase-2-1-1-evidence.json`): `cancellationCheck.ttsCancelled === false` because `onnxruntime-web` WASM ran synchronously on Node's main thread until the utterance finished, delaying the `AbortSignal` timer.
   - `bridge/server.mjs` `/tts` buffers the entire WAV before responding (no chunked HTTP streaming to the browser yet).
   - `src/lib/tts.ts:744–748` only sends `{ text }`, ignoring `voice` (`m1`/`f1`), `role`, `manner`, and `pace`.
4. **English Brand/App Mangling in `whisper-base-uzbek`:**
   - Live evidence (`phase-2-1-1-evidence.json`):
     - `"Kompyuter tizimi tayyor. Buyruqlaringizni tinglayapman."` → **`WER 0.00 / CER 0.00`**
     - `"Kompyuterimning xotirasini tekshir."` → **`WER 0.00 / CER 0.00`** (`intent: system_inspect`)
     - `"Assalomu alaykum! Men JARVIS yordamchisiman, sizga qanday yordam bera olaman?"` → **`WER 0.30 / CER 0.1216`** (`"janriy aytsa"` instead of `"JARVIS"`)
     - `"JARVIS, Chrome dasturini och."` → **`WER 0.50 / CER 0.1852`** (`"jarvirus kromi dasturini och"` — intent happened to stay `open_resource`).
5. **Wake-Word Drift Between `src/lib/voice.ts` and `src/App.tsx`:**
   - `src/lib/voice.ts:80` includes Cyrillic `жарвис`, while `src/App.tsx:75–79` (`NAME`, `BARE_NAME`, `LEADING_NAME`) only strips English spellings (leaving Cyrillic `"Жарвис"` or `"jarvirus"` in the prompt!).
6. **Legacy Claude Chrome Dependency (`bridge/chrome.mjs:27–37, 70–71`):**
   - Depends on Anthropic's undocumented extension (`fcoeoabgfenejglbffodgkkbkcdhcgfn`) and named pipe `\\.\pipe\claude-mcp-browser-bridge-<user>`. Currently **`chromeBridgeAvailable: false`**.
7. **Autonomous Orchestrator Is a Simple Loop (`bridge/ai/orchestrator.mjs`):**
   - Single `for (let step = 0; step < 6; step++)` loop with 60s deadline — **no** DAG task planner, **no** idempotency/duplicate prevention, **no** checkpoint/resume, **no** background job manager, **no** slot extractor feeding tool args.

---

## 2. Capability-by-Capability Status Matrix

| Domain | Capability | Status | Exact Source & Evidence |
|---|---|---|---|
| **AI Brain** | Multi-provider router (`openrouter`, `groq`, `gemini`), free-only cost gate, circuit breaker, failover | **VERIFIED** | `bridge/ai/model-router.mjs`, `provider-config.mjs`; live `GET /providers` (`ready=True`, 3 connected, `freeOnly=True`, `allowPaid=False`); `test/multi-provider.test.mjs` PASS. |
| **AI Brain** | Gemini `gemini-3.8-flash` live generation | **NEEDS REAL-WORLD TEST** | Configured (`state=connected`), previously returned upstream `HTTP 503 UNAVAILABLE` during high demand. |
| **AI Brain** | Ollama Local / Ollama Cloud | **NOT IMPLEMENTED (disabled)** | Adapters exist & unit-tested; both disabled by default (`enabled=False`). |
| **AI Brain** | Memory persistence across provider switches | **VERIFIED** | `bridge/ai/memory.mjs` (`9,142` B `memory.json`, valid JSON); `test/uzbek-intelligence.test.mjs` PASS. |
| **Security** | Loopback `127.0.0.1`, Host/Origin DNS-rebinding & CSWSH defense | **VERIFIED** | `bridge/server.mjs:74–164, 1123–1140`; `test/bridge-network.test.mjs` PASS. |
| **Security** | SSRF protection (`vetTarget`, symlink checks, `pathProblem`) | **VERIFIED** | `bridge/net.mjs`, `bridge/policy.mjs`; `test/policy.test.mjs` PASS. |
| **Security** | Read-only policy (`ALLOW_WRITES=false`), `ApprovalEngine`, redacted `AuditLogger` | **VERIFIED** | `bridge/ai/approval-engine.mjs`, `bridge/windows/audit-log.mjs`; live `audit.jsonl` + `audit-phase-203.jsonl` (`11` entries). |
| **Security** | Risk-tiered consent for external comms, elevated PowerShell, payments | **PARTIALLY VERIFIED** | Low/medium/high tiers exist; high-risk hard-blocked when `ALLOW_WRITES=false`. No UAC/elevated workflow or idempotency token yet. |
| **Uzbek Core** | 8 language modules (`uz-Latn` default, `uz-Cyrl`, `en`, `auto`), transliteration, apostrophes | **PARTIALLY VERIFIED** | `bridge/language/*.mjs`; 60-case text eval: **intent `51/60` (85.0%)**, **lang `54/60` (90.0%)**, **entity `56/57` (98.2%)**. Misses on inflected Uzbek/Russian verbs (`skrinshotini`, `o'qib`, `проверь`, `покажи`). |
| **Uzbek Core** | Structured entity/slot extraction for tool args (app, file type, folder, contact, URL) | **NOT IMPLEMENTED** | `language-router.mjs` outputs only coarse `intent` string; LLM parses raw text alone. |
| **Uzbek STT** | Offline `navai-uz/whisper-base-uzbek` Python worker (WAV in-memory) | **PARTIALLY VERIFIED** | `bridge/speech/whisper_worker.py`, `local-whisper-stt.mjs`; live `loadMs: 768ms`, `WER 0.00` on pure Uzbek, `0.30–0.50` on brand names. |
| **Uzbek STT** | Browser live mic `MediaRecorder` (`webm/opus`) → Local Whisper | **BLOCKED** | Format mismatch: `vad.ts` emits `webm/opus`, `speech-service.mjs` requires `RIFF/WAV`. |
| **Uzbek STT** | Physical human microphone E2E (noisy room, code-switching, barge-in) | **NEEDS REAL-WORLD TEST** | Zero live human mic recordings evaluated yet. |
| **Uzbek STT** | `navai-uz/whisper-medium-uzbek` comparison | **NOT IMPLEMENTED** | Not downloaded; recommended for A/B benchmark vs Base on GTX 1650 (4 GB VRAM) or CPU. |
| **Uzbek TTS** | Offline Gapiring Edge v2 (`m1` male, `f1` female, 24 kHz WAV) | **VERIFIED (backend)** | `bridge/speech/gapiring-tts.mjs`; `m1` (`5.6s`, `268,844` B), `f1` (`3.68s`, `176,684` B), `SoundPlayer.PlaySync()` → `PLAYED_OK`. |
| **Uzbek TTS** | Mid-frame `AbortSignal` cancellation + HTTP streaming + HUD voice selector | **PARTIALLY VERIFIED** | `ttsCancelled: false` in live test (main-thread WASM block); `/tts` buffers full WAV; `src/lib/tts.ts` omits `voice`/`role`/`manner`/`pace`. |
| **Uzbek TTS** | Naturalness / human listening evaluation (numbers, dates, English terms) | **NEEDS REAL-WORLD TEST** | Technical playback verified; subjective pronunciation rating not yet recorded. |
| **Windows** | System info, running apps, window list, active window, display enum, screen health | **VERIFIED** | `bridge/windows/capabilities.mjs:109–428`; live verified against `WinSta0\Default`. |
| **Windows** | Screen capture PNG (`~/.jarvis/captures`) | **VERIFIED** | `capabilities.mjs:433–473`; live verified (`1920x1080` valid PNG, `490,842` B). |
| **Windows** | UI Automation (`FromHandle`, `FindAll`, `ControlView`/`RawView`, 5 patterns, `IsPassword`, no numeric HWND) | **VERIFIED (WPF)** | `capabilities.mjs:478–866`; **15/15 live PASS** on `JARVIS-SAFE-SANDBOX` (`phase-2-0-3-evidence.json`). Needs testing on real third-party apps. |
| **Windows** | `InputSandbox` (HWND+PID+title+TTL+bounds+`IsPassword`+audit) | **VERIFIED** | `bridge/windows/sandbox.mjs`; live verified wrong HWND/PID/expiry/revocation. |
| **Windows** | Approved app launch (`notepad`, `calculator`, `explorer`, `chrome`, `edge`) | **PARTIALLY VERIFIED** | `capabilities.mjs:22–28`; only 5 apps allowlisted. Missing Cursor, Antigravity, Telegram, Office, VS Code, PowerShell. |
| **Windows** | Controlled keyboard/mouse outside sandbox | **PARTIALLY VERIFIED** | Hard-blocked by `ALLOW_WRITES=false`; unit-tested only (`win_mouse_action`, `win_keyboard_action`). |
| **Windows** | File search across Desktop/Documents (e.g. `"Ish stolimdagi PDF fayllarni top"`) | **NOT IMPLEMENTED** | `workspace_search_files` (`tool-registry.mjs:540–555`) searches **only** `~/.jarvis/workspace` (max depth 3, max 40 results). |
| **Windows** | Safe file create/edit/save (Office / project files), recycle-bin-only delete | **NOT IMPLEMENTED** | Only `workspace_write_file` (64 KB text limit, blocked by `ALLOW_WRITES=false`). No Office COM/OpenXML automation. |
| **Windows** | Visual computer-use fallback (screenshot → vision LLM → verified action) | **NOT IMPLEMENTED** | Screen capture exists; no closed-loop vision-action planner/grounder. |
| **Windows** | PowerShell execution & elevated PowerShell (UAC approval workflow) | **NOT IMPLEMENTED** | Intentionally absent for security; needs explicit templated/approved workflow (Phase 3+). |
| **App Adapters** | Cursor, Antigravity, Telegram Desktop, Microsoft Office (Word/Excel/PPT) | **NOT IMPLEMENTED** | Zero dedicated adapters exist. |
| **Browser** | Independent JARVIS MV3 extension + Native Messaging host | **NOT IMPLEMENTED** | Only legacy Claude extension code exists (`bridge/chrome.mjs`). |
| **Browser** | Legacy `chrome_*` / `browser_status` / `browser_tabs` / `browser_read_page` | **BLOCKED** | `chromeBridgeAvailable: false` (Claude extension not installed, pipe absent). |
| **Browser** | Open public URL (`open_approved_url`) | **PARTIALLY VERIFIED** | SSRF-vetted; uses `cmd /c start` without post-launch tab verification (`tool-registry.mjs:624–629`). |
| **Remote** | Smartphone interface (PWA / Telegram bot), secure relay, pairing, signing, replay protection | **NOT IMPLEMENTED** | Bridge is loopback-only (`127.0.0.1:8787`); zero remote modules exist. |
| **Orchestrator** | Multi-step DAG planner, dependency tracking, idempotency, retries, background jobs, checkpoints | **NOT IMPLEMENTED** | `bridge/ai/orchestrator.mjs` has only a bounded 6-step sequential loop. |
| **Tests** | Existing automated regression suite + production build | **VERIFIED** | `73` tests (`72` pass, `0` fail, `1` WSL skip); `npm.cmd run build` PASS (`2.03s`). |
| **Tests** | Real-world app E2E, live mic WER benchmark, browser extension tests, remote security tests | **NOT IMPLEMENTED** | Not yet written because underlying features are pending. |

---

## 3. Repository Structure Check

Actual folders present under `bridge/`: `ai/`, `language/`, `speech/`, `windows/` (plus top-level `brain.mjs`, `chrome.mjs`, `net.mjs`, `page.mjs`, `panels.mjs`, `policy.mjs`, `server.mjs`, `ui.mjs`, `vision.mjs`).  
Requested folders that **do not exist yet**: `bridge/orchestrator/`, `bridge/security/`, `bridge/tools/` (logic currently lives inside `bridge/ai/orchestrator.mjs`, `bridge/policy.mjs` + `bridge/ai/approval-engine.mjs`, and `bridge/ai/tool-registry.mjs`).

*(Note: No `.git` repository exists in `jarvis-main`; initializing one locally on `C:` is strongly recommended before Phase 2.2 so every change is cleanly versioned and reversible.)*

---

## 4. What Is Unsafe / Fragile Today

1. **`tool-registry.mjs:197–200`** defaults missing `verified` field to `true` — risks false-positive success reports.
2. **`open_approved_url`** spawns `cmd.exe /c start "" <url>` without verifying browser process/tab arrival.
3. **`bridge/ai/memory.mjs`** persists `memory.json` non-atomically (`writeFileSync`); a power outage mid-write could truncate memory (upgrade to temp+replace like `sandbox-window.ps1`).
4. **No idempotency keys** on medium/high-risk tool calls — retries or flaky LLM loops could double-launch apps or duplicate actions.
5. **No untrusted-content delimiter** on `read_clipboard` / `browser_read_page` tool outputs before feeding back to cloud LLMs (prompt-injection risk once browser agent activates).
6. **Non-English brand/app recognition** (`whisper-base-uzbek` mangling `"Chrome"` → `"kromi"` and `"JARVIS"` → `"jarvirus"`).
7. **Live Bridge console banner** (`bridge/server.mjs:1167`) prints stale `"using browser fallback voice"` even when local `local-whisper` and `gapiring-edge-v2` are ready.
8. **All 24 tool schemas sent on every LLM call** (~2.5–3k prompt tokens/step), exhausting Groq Free Plan `8,000` TPM quickly during multi-step tool chains.
