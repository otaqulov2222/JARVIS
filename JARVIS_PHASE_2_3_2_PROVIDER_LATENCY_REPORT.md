# JARVIS Phase 2.3.2 — Provider Latency Report

**Date:** 2026-12-24  
**Test Mode:** Sequential isolated provider calls (strict explicit `provider` override, `maxRetries=0`, NO failover).  
**Generation Parameters:** `maxTokens=128`, `temperature=0.2`, `stream=true`, `tools=[]`, identical `buildUzbekSystemPrompt({ outputLanguage: 'uz-Latn', allowWrites: false })` (`2,265` chars), empty conversation history.  
**Temporary Priority Override:** `JARVIS_PROVIDER_PRIORITY=groq,gemini,openrouter` (process-local only; `process.env` confirmed `<unset>` afterward; default config untouched).  
**Safety Policy:** `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `AUTO_TOP_UP=false`.

> **Note on statistics:** Only `n=3` sequential prompts were executed per provider. Per benchmark rules, **no p50 or p95 estimates are reported** — only raw per-call values plus simple observed range/average.

## 1. Per-Request Raw Measurements

| Provider | # | Actual Model | HTTP | TTFT (ms) | Total (ms) | Prompt / Compl / Reason Tokens | Finish | Visible Chars | Fallback Events |
|---|---:|---|---:|---:|---:|---|---|---:|---:|
| `groq` | 1 | `openai/gpt-oss-120b` | `200` | `822.3` | `1,039.6` | `890 / 128 / 30` | `length` | `306` | `0` |
| `groq` | 2 | `openai/gpt-oss-120b` | `200` | `386.4` | `562.9` | `896 / 128 / 45` | `length` | `208` | `0` |
| `groq` | 3 | `openai/gpt-oss-120b` | `200` | `229.5` | `410.7` | `883 / 128 / 51` | `length` | `213` | `0` |
| `gemini` | 1 | `gemini-3.8-flash` | `503` | `null` | `3,121.1` | `—` | `provider_error` | `0` | `0` |
| `gemini` | 2 | `gemini-3.8-flash` | `null` | `null` | `30,016.5` | `—` | `timeout` | `0` | `0` |
| `gemini` | 3 | `gemini-3.8-flash` | `503` | `null` | `14,231.1` | `—` | `provider_error` | `0` | `0` |
| `openrouter` | 1 | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | `200` | `null` | `3,702.4` | `878 / 128 / 128` | `length` | **`0`** | `0` |
| `openrouter` | 2 | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | `200` | `2,174.1` | `3,612.7` | `878 / 121 / 50` | `stop` | `196` | `0` |
| `openrouter` | 3 | `recursive/flint-v1.1:free` | `200` | `4,901.6` | `5,773.5` | `900 / 128 / 111` | `length` | `70` | `0` |

## 2. Health Probe vs Actual Chat Latency (Critical Distinction)

| Provider | Prior `GET /models` Probe | Actual Chat Result (`n=3`) |
|---|---|---|
| `groq` | `527 ms` | **`410.7–1,039.6 ms`** (avg `671.1 ms`, `3/3` HTTP 200) |
| `gemini` | `432 ms` | **`0/3` FAILED** (`503` at `3.1 s`, timeout at `30.0 s`, `503` at `14.2 s`) |
| `openrouter` | `15,759 ms` (prior `liquid/lfm-3-1.7b:free` chat) | **`3,612.7–5,773.5 ms`** (avg `4,362.9 ms`, `3/3` HTTP 200, but `#1` returned `0` visible chars!) |

## 3. Observed Groq Server-Side Breakdown & Rate-Limit Headers

From `x_groq.usage` and HTTP response headers:
- **#1:** `queue_time=0.296s`, `prompt_time=0.021s`, `completion_time=0.312s` | `requests: 81/100` (reset `4h33m36s`), `tokens: 6982/8000` (reset `7.635s`).
- **#2:** `queue_time=0.186s`, `prompt_time=0.030s`, `completion_time=0.245s` | `requests: 80/100` (reset `4h48m0s`), `tokens: 6255/8000` (reset `13.087s`).
- **#3:** `queue_time=0.038s`, `prompt_time=0.021s`, `completion_time=0.249s` | `requests: 79/100` (reset `5h2m24s`), `tokens: 5520/8000` (reset `18.6s`).
- OpenRouter confirmed `cost: 0` (`is_byok: false`, `upstream_inference_cost: 0`) on all 3 calls. No rate-limit headers returned by OpenRouter or Gemini.
