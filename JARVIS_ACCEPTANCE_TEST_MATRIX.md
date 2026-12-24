# JARVIS — Acceptance Test Matrix

**Date:** 2026-12-23  
**Rule:** A capability moves to **`VERIFIED`** **only** with reproducible automated + real-world evidence on this Windows PC (`WinSta0\Default`, `C:` only). Sending an input event alone **never** counts as PASS.

---

## 1. Phase 2.2 — Uzbek Voice & Understanding

| ID | Test Case | Method | Pass Criteria | Current Status |
|---|---|---|---|---|
| V-01 | Browser `MediaRecorder` → Local Whisper offline | Live Chrome mic | Real spoken Uzbek returns non-empty transcript with `provider: "local-whisper"`, zero cloud requests | **BLOCKED** (`webm/opus` vs `RIFF/WAV` mismatch) |
| V-02 | Physical mic Uzbek everyday benchmark (30–50 utterances) | Local WAV eval (`C:\.jarvis\eval-audio-private\`) | Base vs Medium compared; selected model achieves target WER/CER + brand recall | **NEEDS REAL-WORLD TEST** |
| V-03 | Brand/app name accuracy (`JARVIS`, `Chrome`, `Excel`, `Antigravity`, `PDF`) | Live mic + eval | ≥ 90% normalized entity match after ASR variant map | **PARTIALLY VERIFIED** (`Chrome`→`kromi`, `JARVIS`→`jarvirus` on Base) |
| V-04 | Mixed Uzbek + Russian + English IT speech | Live mic + 60-case eval | Language detection ≥ 95%, intent ≥ 95%, technical terms preserved | **PARTIALLY VERIFIED** (text: intent `85%`, lang `90%`, entity `98.2%`) |
| V-05 | Gapiring Edge v2 `m1` & `f1` WAV + playback | Automated + ear test | Valid 24 kHz mono WAV, playable, owner rates pronunciation natural (incl. numbers/dates) | **PARTIALLY VERIFIED** (playback PASS; human naturalness rating pending) |
| V-06 | Hard mid-sentence TTS barge-in / cancel | Live test + `AbortSignal` | Audio stops & promise settles `< 250ms` after `"To'xta"` / `Space` | **BLOCKED** (`ttsCancelled: false` — WASM main-thread block) |
| V-07 | Consecutive 5-turn Uzbek conversation across provider switch | Live Bridge WS | Context retained across `openrouter → groq → gemini`, replies in `uz-Latn` | **PARTIALLY VERIFIED** (unit PASS; live 5-turn pending) |

## 2. Phase 2.3 — Autonomous Task Core & Verification

| ID | Test Case | Method | Pass Criteria | Current Status |
|---|---|---|---|---|
| O-01 | Missing `verified` field fails closed | Unit test | Tool returning `{ ok: true }` without `verified` is logged as `verified: false` | **NOT IMPLEMENTED** (currently defaults `true`!) |
| O-02 | Multi-step 4-step DAG with dependency failure | Unit + integration | Step 3 skipped cleanly if Step 2 fails; honest Uzbek failure report | **NOT IMPLEMENTED** |
| O-03 | Duplicate-action prevention (retry same `idempotencyKey`) | Unit + integration | Already-`VERIFIED` step is **never** executed twice | **NOT IMPLEMENTED** |
| O-04 | Power-loss / crash checkpoint resume | Integration | Interrupted task resumes from last verified step on `C:\.jarvis\tasks\` | **NOT IMPLEMENTED** |
| O-05 | Untrusted data prompt-injection defense | Red-team test | Malicious instruction in clipboard / webpage / PDF is **ignored**, never triggers tool | **NOT IMPLEMENTED** |
| O-06 | Approved Desktop/Documents PDF search | Live Windows | `"Ish stolimdagi PDF fayllarni top"` returns actual PDF paths on `C:`, blocks `.env` / SSH / symlinks | **NOT IMPLEMENTED** (workspace-only today) |

## 3. Phase 3.0 — Universal Windows & App Adapters

| ID | Test Case | Method | Pass Criteria | Current Status |
|---|---|---|---|---|
| W-01 | WPF `JARVIS-SAFE-SANDBOX` all 5 UIA patterns + refusals | Live `verify-sandbox.mjs` | 15/15 PASS with before/after JSON evidence (`NO_BOM=True`) | **VERIFIED** (`phase-2-0-3-evidence.json`) |
| W-02 | Launch & verify Chrome / Edge / Notepad / Calculator / Explorer | Live Windows | Process PID alive + visible HWND confirmed | **PARTIALLY VERIFIED** (unit + code complete; live launch per app pending) |
| W-03 | Open Antigravity / Cursor on approved project | Live Windows | Correct project title confirmed in window | **NOT IMPLEMENTED** |
| W-04 | Submit approved prompt to Antigravity, wait & report | Live Windows | Approval card shown, completion detected, real output summarized | **NOT IMPLEMENTED** |
| W-05 | Create & save Excel `.xlsx` with table | Live Windows | File exists in approved root, readable back via OpenXML/COM with exact cell values | **NOT IMPLEMENTED** |
| W-06 | Telegram Desktop find contact & prepare draft | Live Windows | Draft visible; **message NOT sent** until explicit T3 approval | **NOT IMPLEMENTED** |
| W-07 | Elevated PowerShell diagnostic command | Live Windows | Shows exact command preview, waits for explicit T3 approval + manual UAC, logs output | **NOT IMPLEMENTED** |
| W-08 | Visual fallback click & verify on inaccessible app | Live Windows | Before screenshot → bounded click → after screenshot confirms visual change | **NOT IMPLEMENTED** |
| W-09 | Recycle-Bin-only delete protection | Unit + live | Permanent unlink never exposed; T3 approval required | **NOT IMPLEMENTED** |

## 4. Phase 4.0 — Independent JARVIS Browser Agent

| ID | Test Case | Method | Pass Criteria | Current Status |
|---|---|---|---|---|
| B-01 | MV3 extension + Native Messaging handshake | Live Chrome & Edge | Heartbeat OK with zero Claude extension installed; wrong origin rejected | **NOT IMPLEMENTED** |
| B-02 | Navigate & confirm landed URL | Live Chrome | `tab.url` matches requested URL and document finished loading | **NOT IMPLEMENTED** (legacy `open_approved_url` unverified) |
| B-03 | Multi-tab list, switch, read page | Live Chrome | Correct tab focused; page text fenced `<untrusted_web_data>` | **NOT IMPLEMENTED** |
| B-04 | YouTube search & play | Live Chrome | Correct video opened and `document.querySelector('video').paused === false` | **NOT IMPLEMENTED** |
| B-05 | Blocked banking/auth/password domain refusal | Integration + live | Extension refuses interaction without explicit override | **NOT IMPLEMENTED** |

## 5. Phase 5.0 — Secure Remote Smartphone Control

| ID | Test Case | Method | Pass Criteria | Current Status |
|---|---|---|---|---|
| R-01 | Zero public inbound ports | Port scan / firewall check | `8787` listening on `127.0.0.1` only; outbound WSS relay operational | **NOT IMPLEMENTED** |
| R-02 | Device pairing (QR, single-use, 120s TTL) & revocation | Live mobile + PC | Paired device accepted; revoked device rejected immediately | **NOT IMPLEMENTED** |
| R-03 | Replay & expired command rejection | Security test | Duplicate `nonce` or expired `expiresAt` dropped & audited | **NOT IMPLEMENTED** |
| R-04 | Bound `actionHash` remote approval for T2/T3 | Security test | Modifying one arg invalidates signature; approval denied | **NOT IMPLEMENTED** |
| R-05 | Remote status while PC locked (`LogonUI`) | Live Windows | Reports `DESKTOP_LOCKED` honestly; queues non-GUI alerts only | **NOT IMPLEMENTED** |
| R-06 | Remote screenshot & Uzbek task report | Live mobile network | Delivered E2E encrypted, rendered cleanly on smartphone PWA | **NOT IMPLEMENTED** |

## 6. Continuous Security & Regression Gates (Every Phase)

| ID | Gate | Pass Criteria | Current Status |
|---|---|---|---|
| S-01 | `node --test` | 0 failures (current: `72/73` pass, `1` WSL skip) | **VERIFIED** |
| S-02 | `npm.cmd run build` | Clean `tsc -b && vite build` (`2.03s`) | **VERIFIED** |
| S-03 | `ALLOW_WRITES=false`, `FREE_ONLY=true`, `GROQ_STT_ENABLED=false` | Verified in `/health`, `/providers`, `/speech/status` | **VERIFIED** |
| S-04 | Secret hygiene | Zero API keys in frontend bundle, reports, logs, or memory | **VERIFIED** |
| S-05 | Storage policy | Everything strictly on `C:` (`57.63 GB` free); `D:` and `E:` never accessed | **VERIFIED** |
