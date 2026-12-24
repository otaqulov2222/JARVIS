# JARVIS Phase 2.3.1 — Latency Report

**Date:** 2026-12-24  
**Scope:** Measured local deterministic latency, cold vs warm V8 timing, live browser round-trip, and live provider telemetry.

## 1. Deterministic `capability_query` Latency (Measured)

Source: `node --test test/phase-231-live-quality.test.mjs`

| Metric | Value | Target | Status |
|---|---|---|---|
| Cold first-ever Latin call (`Nimalar qila olasan?`) | `70.87 ms` | one-time JIT compile | Noted honestly |
| Cold first-ever Cyrillic call (`Что ты умеешь?`) | `200.52 ms` | one-time Unicode/regex compile | Noted honestly |
| Warm steady-state `p50` (`n=24`) | **`0.28 ms`** | `< 100 ms` | **PASS** |
| Warm steady-state `p95` (`n=24`) | **`2.62 ms`** | `< 100 ms` | **PASS** |
| Warm steady-state `max` (`n=24`) | **`17.70 ms`** | `< 100 ms` | **PASS** |

Per-input standalone profiler (`ROUND 1` cold vs `ROUND 2` warm):
- `Nimalar qila olasan?`: `68.65 ms` resolve / `5.20 ms` runTurn → **`0.30 ms` resolve / `1.84 ms` runTurn**
- `Telegramni ochmasdan nimalar qila olishingni tushuntir.`: `17.41 ms` resolve / `0.90 ms` runTurn → **`0.35 ms` resolve / `0.40 ms` runTurn**
- `Что ты умеешь?`: `241.25 ms` resolve / `0.52 ms` runTurn → **`0.26 ms` resolve / `0.33 ms` runTurn**
- `What can you do?`: `0.33 ms` resolve / `0.31 ms` runTurn → **`0.24 ms` resolve / `0.28 ms` runTurn**

## 2. Live Browser Round-Trip (Measured on `PID 24176`)

- Input via ControlBar (`http://localhost:5173`): `"Salom JARVIS."`
- Assistant response displayed: `"Salom. Qanday yordam beray?"`
- Measured end-to-end UI round-trip: **`316 ms`** (pre-2.3.1 Bridge already fast-routed greetings).
- Note: Live `"nmalar qilaolasan"` round-trip on `PID 24176` cannot reflect Phase 2.3.1 `<100 ms` deterministic routing until the owner restarts `PID 24176`.

## 3. Live Provider Telemetry (`GET http://127.0.0.1:8787/providers`)

Current configured priority (`bridge/ai/provider-config.mjs:151`):
`openrouter,groq,gemini,ollama-local,ollama-cloud`

| Provider | Model | State | Reported Latency | Measurement Type | Requests / OK / Err |
|---|---|---|---|---|---|
| `openrouter` | `openrouter/free` → **`liquid/lfm-3-1.7b:free`** | `connected` | **`15,759 ms`** (avg `15,759 ms`) | Real chat completion (`930` prompt / `2,523` completion tokens) | `3 / 1 / 1` |
| `groq` | `openai/gpt-oss-120b` | `connected` | `527 ms` | Health/discovery probe ONLY (`11` models) | `0 / 0 / 0` |
| `gemini` | `gemini-3.8-flash` | `connected` | `432 ms` | Health/discovery probe ONLY (`50` models) | `0 / 0 / 0` |
| `ollama-local` | `null` | `disabled` | `null` | disabled | `0 / 0 / 0` |
| `ollama-cloud` | `null` | `disabled` | `null` | disabled | `0 / 0 / 0` |

> **Important honesty note:** `groq` (`527 ms`) and `gemini` (`432 ms`) figures in `GET /providers` are **health/model-discovery probe latencies**, NOT measured chat generation latencies, because `0` chat requests have been routed to them in this Bridge session.

## 4. Owner Approval Requested (No Silent Change Made)

To fix slow/garbled **open-ended** LLM turns (currently stuck on `liquid/lfm-3-1.7b:free @ 15,759 ms`), please approve one of:
1. Change `JARVIS_PROVIDER_PRIORITY` to `groq,gemini,openrouter,ollama-local,ollama-cloud` (keeping `FREE_ONLY=true` and `ALLOW_PAID_MODELS=false`), then run a real 128-token chat latency/quality probe on Groq and Gemini.
2. Keep `openrouter` first, or pin a specific stronger verified `:free` OpenRouter model after checking eligibility.

No priority or `.env` change was made without approval.
