# JARVIS Phase 2.2.10 — Real Latency Baseline & Optimization Report

**Date:** 2026-12-24  
**Scope:** Measured real local timings only (zero invented numbers). `C:` only (`91.25 GB` free).

## 1. Real Measured Component Latency Breakdown

| Stage / Operation | Samples | p50 | p95 | Max | Source / Notes |
|---|---:|---:|---:|---:|---|
| `language-router` (`resolveLanguageTurn`) | 100 | **`0.176 ms`** | **`0.957 ms`** | `66.447 ms` | Cold first call included |
| `GET /health` | 5 | **`3.7 ms`** | `3.8 ms` | `3.8 ms` | Live Bridge loopback |
| `GET /apps` (cached) | 5 | **`1.9 ms`** | `945.5 ms` | `945.5 ms` | First call scans Start Menu + App Paths |
| `GET /windows/diagnostics` | 3 | **`807.9 ms`** | `831.4 ms` | `831.4 ms` | Spawns cold PowerShell per call |
| Local STT (`whisper-base-uzbek`, warm) | 20 | `625 ms` (last) | — | — | Live `/speech/status`, `20/20` ok, `0` errors |
| Buffered `POST /tts` (Gapiring Edge v2) | 8 | `5615 ms` (last) | — | — | Live `/speech/status` (full synthesis wait) |
| Streaming `POST /tts/stream` (Gapiring Edge v2) | 1 | **`122 ms` TTFB** | — | `1492 ms` total | `11` chunks, `222,720` bytes PCM |
| `win_active_window` (audit.jsonl) | 1 | `1096 ms` | `1096 ms` | `1096 ms` | Historical `audit.jsonl` |
| `win_list_windows` (audit.jsonl) | 1 | `988 ms` | `988 ms` | `988 ms` | Historical `audit.jsonl` |
| `win_capture_screen` (audit.jsonl) | 1 | `721 ms` | `721 ms` | `721 ms` | Historical `audit.jsonl` |
| `win_uia_inspect` (audit.jsonl) | 3 | `975 ms` | `1148 ms` | `1148 ms` | Historical `audit.jsonl` |
| `system_info` (audit.jsonl) | 1 | `1554 ms` | `1554 ms` | `1554 ms` | Historical `audit.jsonl` |
| `open_approved_app` verified (pre-2.2.8) | 2 | `6806 ms` | `6806 ms` | `6806 ms` | Pre-`focused_existing` fast path |
| `open_approved_app` started (pre-2.2.8 `exebox`) | 1 | `11680 ms` | `11680 ms` | `11680 ms` | Pre-`Default` desktop fix |

## 2. Fast Deterministic Routing Optimization Applied (Phase 2.2.10)

Added `_tryFastLocalRoute()` in [bridge/ai/orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs), bypassing multi-second cloud LLM round-trips for crystal-clear high-confidence intents while preserving memory, verification honesty, and permission gates:

| Real Measured Command | Mode | LLM Calls | Real Latency | Output |
|---|---|---:|---:|---|
| `"Salom JARVIS."` | `deterministic_fast` | **`0`** | **`57.97 ms`** | `"Salom. Qanday yordam beray?"` |
| `"Telegramdan hammaga salom deb yoz."` | `deterministic_fast` | **`0`** | **`3.73 ms`** | Immediate bulk-block clarification |
| `"Kompyuterimning xotirasini tekshir."` | `deterministic_fast` | **`0`** | **`818.31 ms`** | `"Xotira: 63.8 GB dan 44.9 GB bo‘sh (30% band), 36 ta CPU oqimi."` |

## 3. ElevenLabs Low-Latency Status Check (Zero Key Exposure)

Read-only probe against current backend `.env` key:
- `/v1/user/subscription`: **`HTTP 401 missing_permissions`** (`550 ms`)
- `/v1/models`: **`HTTP 401 missing_permissions`** (`206 ms`)
- `/v1/voices`: **`HTTP 401 missing_permissions`** (`205 ms`)
- **Action:** Kept **Gapiring Edge v2 streaming** (`122 ms` TTFB) as active local TTS until the owner grants read/TTS scopes on ElevenLabs.

## 4. Remaining Bottlenecks

1. Cold `powershell.exe` startup (`~800–1000 ms`) per Windows capability call (`system_info`, `win_uia_inspect`, `win_list_windows`). A persistent local PowerShell worker session would cut this dramatically in a future phase.
2. Live voice capture + endpointing + Whisper Medium/Small human-speech latency have `0` real human recordings yet (`NEEDS REAL-WORLD TEST`).
