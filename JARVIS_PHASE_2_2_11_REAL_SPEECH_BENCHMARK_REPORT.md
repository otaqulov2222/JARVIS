# JARVIS Phase 2.2.11 — Real Human Speech Benchmark Report

**Date:** 2026-12-24  
**Status:** **`NEEDS OWNER RECORDING`** (`0` real human recordings currently exist)  
**Storage:** `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\` (`C:` drive only, zero cloud audio uploads)

---

## 1. Current Verified Recording State

Inspected `C:\Users\VAKSINA\.jarvis\voice-benchmark\human\recordings.json`:
```json
[]
```
- Real human Uzbek recordings: **`0 / 30`**
- Real human Russian recordings: **`0 / 15`**
- Real human English recordings: **`0 / 15`**
- Real human Mixed-language recordings: **`0 / 15`**
- **Total:** **`0 / 75`**

Per policy, synthetic Gapiring TTS audio is **NOT** substituted as proof of real human microphone accuracy, and **no** WER/CER/latency figures are fabricated.

---

## 2. Target 75-Utterance Office Acceptance Benchmark Specification

| Category | Count | Sample Reference Utterances |
|---|---|---|
| **Uzbek (primary)** | `30` | `"Salom JARVIS."`, `"Assalomu alaykum, JARVIS. Kompyuterimning xotirasini tekshir."`, `"Telegramni och."`, `"Antigravity dasturini och."`, `"Saved Messages bo'limiga xabar yubor: test."`, `"Bugungi ishlarim haqida qisqa javob ber."` |
| **Russian** | `15` | `"Привет, Джарвис."`, `"Проверь оперативную память компьютера."`, `"Открой Telegram."`, `"Открой браузер Chrome."`, `"Остановись."` |
| **English** | `15` | `"Hello JARVIS."`, `"Check my computer memory."`, `"Open Telegram."`, `"Open Chrome browser."`, `"Stop speaking."` |
| **Mixed (UZ+EN / UZ+RU)** | `15` | `"Telegramni och va Saved Messages'ga yoz."`, `"Cursor orqali bu faylni tekshir."`, `"Chrome brauzerida YouTube och."`, `"JARVIS, памятьни текшир."` |

---

## 3. Required Metrics (Measured Per Model Sequentially, 16 kHz Mono PCM WAV)

1. Language Identification accuracy (`uz-Latn`, `uz-Cyrl`, `ru`, `en`, `uz-en`, `uz-ru`, `unknown`)
2. WER & CER (raw transcript kept immutable alongside normalized text)
3. Exact short command accuracy (`"Salom JARVIS."`, `"Telegramni och."`, etc.)
4. Application / entity recognition accuracy
5. Intent classification accuracy
6. False command execution rate (must be **`0%`** on uncertain/corrupted transcripts!)
7. Average and `p95` CPU inference latency
8. Peak RAM consumption (sequential loading — never load two models simultaneously)

---

## 4. Hardware Context

- **Microphone:** Realtek ALC897 mono endpoint (`48 kHz / 1ch` in Chromium) — **`HARDWARE LIMITED`** (no microphone array, no spatial beamforming, no pitch-based speaker claiming).
- **Audio & privacy controls preserved:** `manualStopLatch`, `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, local-only WAV storage.
