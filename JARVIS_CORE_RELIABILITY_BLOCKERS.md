# JARVIS — Core Reliability Blockers (Parallel Tracks A–C)

**Date:** 2026-12-24  
**Rule:** Do **NOT** mark unresolved core functional issues as complete just because the UI redesign progresses.

## 1. Track A — Uzbek Intelligence & Acoustic Reality

| Blocker | Status | Actual Evidence | Next Safe Action |
|---|---|---|---|
| Real human Uzbek speech benchmark | **`BLOCKED (0 RECORDINGS)`** | `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json` is empty (`[]`). | Owner records 15 office-condition Uzbek commands via `DIAGNOSTIKA` → `OVOZ BENCHMARK (15 BUYRUQ)` across already-downloaded `Base`, `Small`, `Medium`. |
| Microphone array / spatial separation | **`HARDWARE LIMITED`** | Realtek ALC897 analog jack (`VEN_10EC&DEV_0897`), mono `48 kHz / 1ch` in Chromium. No USB array/webcam connected. | Directional USB headset or beamforming array mic recommended for noisy office rooms. |
| Owner speaker verification | **`MODEL_APPROVAL_REQUIRED`** | `GET /speaker/profile` → `embeddingModelAvailable: false`; `POST /enroll` → `HTTP 409`. No fake pitch/frequency heuristic used. | Separate owner approval to download `ECAPA-TDNN`/`WeSpeaker` + `RNNoise`/`DeepFilterNet` (`< 300 MB`, `C:` only). |
| ElevenLabs TTS API scopes | **`BLOCKED (HTTP 401)`** | `/v1/user/subscription`, `/v1/models`, `/v1/voices` all return `401 missing_permissions`. | Owner updates key scopes in ElevenLabs dashboard; until then Gapiring Edge v2 streaming (`122 ms` TTFB) stays active. |

## 2. Track B — Task Execution & Telegram Automation

| Blocker | Status | Actual Evidence | Next Safe Action |
|---|---|---|---|
| Live Saved Messages verification | **`FIXED IN CODE — NEEDS OWNER LIVE TEST`** | Root cause reproduced (`"orqaliga nima deb yozay?"` from unsplit colon + missing self-chat support). Fixed in `slot-extractor.mjs`, `language-router.mjs`, `telegram-adapter.mjs`; dry-run passes (`Saved Messages`, exact 66-char message, `telegram_direct_send_approved`). | Confirm running `Default`-desktop Bridge picked up the latest Saved Messages fix, then authorize one real test send to `Saved Messages`. |
| Telegram sent-bubble UIA proof | **`PARTIALLY VERIFIED`** | `TelegramAdapter.sendMessage()` verifies `PID`, `HWND`, foreground focus, and recipient UIA header, then honestly returns `verified: false` until actual sent-bubble confirmation is implemented. | Test live Telegram Qt UIA tree on `Default` desktop to locate reliable message input & sent-message selector before enabling auto-Enter. |
| `SCOPED_WORKSPACE_EDIT` (approved project folders without global `ALLOW_WRITES`) | **`NOT IMPLEMENTED LIVE`** | `workspace_write_file` currently stays `blocked_read_only` while `ALLOW_WRITES=false`. | Implement opt-in, independently revocable `scopedWorkspaceEdit` policy strictly bounded by `pathProblem()` (blocks `.env`/credentials/deletes) during next planned Bridge restart. |
| PowerShell cold-start overhead | **`PERFORMANCE GAP`** | `win_uia_inspect` / `win_list_windows` / `system_info` take `~800–1500 ms` due to cold `powershell.exe` spawn. | Add persistent safe local worker session only after functional reliability stabilizes. |
| Legacy Chrome extension bridge | **`UNAVAILABLE`** | `chromeBridgeAvailable: false` (requires separate JARVIS Manifest V3 extension — Browser Agent explicitly NOT started). | Defer until owner starts Browser Agent phase. |

## 3. Track C — Voice Lifecycle & Response Integrity

| Item | Status | Evidence |
|---|---|---|
| `manualStopLatch` + monotonic `sessionGen` | **`VERIFIED (CODE)` / `NEEDS REAL-WORLD TEST`** | Preserved in [src/lib/voice-session-controller.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/voice-session-controller.ts); requires repeated physical mic ON/OFF test in owner browser. |
| Singleton `AudioPlaybackManager` (no two voices) | **`VERIFIED (CODE)`** | Preserved in [src/lib/tts.ts](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/tts.ts); refuses hidden English browser TTS fallback for Uzbek. |
| Rapid duplicate ask suppression (`2,500 ms`) | **`VERIFIED (CODE)`** | Added in [bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs); prevents double-Enter / double-STT double execution. UI canonical `messageId` deduplication planned in Roadmap Stage 1. |
| `Default` desktop 7/7 T1 app launches | **`LIVE VERIFIED`** | `C:\Users\VAKSINA\.jarvis\phase-2-2-9-evidence.json` (`7/7 PASS`, `prompts: 0`, real `HWND`s). |

## 4. Security & Storage Guardrails (All Green)

- `C:` drive exclusively (`~91.2 GB` free; never touches `D:` or `E:`).
- `allowWrites: false`, `telegramDirectSend: true`, `standingT1Apps: true`, `freeOnly: true`, `groqSttEnabled: false`.
- Backups preserved under `C:\Users\VAKSINA\.jarvis\backups\`.
- Browser Agent and Remote Control remain **NOT started**.
