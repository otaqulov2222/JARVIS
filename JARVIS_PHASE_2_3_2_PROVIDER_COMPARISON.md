# JARVIS Phase 2.3.2 — Provider Comparison & Recommendation

**Date:** 2026-12-24  
**Status:** Recommendation ONLY — **permanent `JARVIS_PROVIDER_PRIORITY` has NOT been changed.**

## 1. Side-by-Side Comparison (`n=3` identical sequential Uzbek prompts, `maxTokens=128`)

| Criterion | Groq (`openai/gpt-oss-120b`) | OpenRouter (`openrouter/free`) | Gemini (`gemini-3.8-flash`) |
|---|---|---|---|
| Success Rate (HTTP 200) | **3 / 3 (100%)** | 3 / 3 HTTP 200, **2 / 3 non-empty** | **0 / 3 (0%)** |
| Observed Total Latency | **`410.7–1,039.6 ms`** (avg `671.1 ms`) | `3,612.7–5,773.5 ms` (avg `4,362.9 ms`) | `3,121.1–30,016.5 ms` (all failed) |
| Observed TTFT | **`229.5–822.3 ms`** | `2,174.1–4,901.6 ms` (`null` on #1) | `null` |
| Model Consistency | **100% deterministic** (`openai/gpt-oss-120b`) | **Unpredictable** (`nemotron-30b`, `flint-v1.1`; prior `liquid/lfm-3-1.7b:free`) | `gemini-3.8-flash` (unavailable) |
| Uzbek Grammar & Naturalness | **Excellent** (natural, crisp literary Uzbek) | **Poor** (nonsensical phrasing) | Not evaluable (`0/3`) |
| Factual Correctness | **3 / 3 accurate** | **0 / 2 accurate** | Not evaluable (`0/3`) |
| Markdown Leakage | **0 / 3** | **1 / 3** (`**API**`) | N/A |
| Free-Tier Verification | Verified (`100` req window, `8,000` TPM observed) | Verified (`cost: 0` on all 3 calls) | Free endpoint unreachable (`503`/timeout) |
| Reasoning Token Burn (`cap=128`) | `30–51` tokens (leaves `77–98` for answer) | `50–128` tokens (can leave `0` chars!) | N/A |
| Truncation at `maxTokens=128` | `3 / 3` (`length`, minor end clipping) | `2 / 3` (`length`; #1 empty, #3 `70` chars) | N/A |

## 2. Recommended Priority Order (Pending Owner Approval)

**Recommended:**
```text
JARVIS_PROVIDER_PRIORITY=groq,openrouter,gemini,ollama-local,ollama-cloud
```

**Why:**
1. **`groq` (`openai/gpt-oss-120b`) FIRST:** Only provider delivering fast (`0.4–1.0 s`), reliable (`3/3`), accurate, natural Uzbek with zero Markdown leakage and consistent model identity. Watch Groq's tight free-tier limits (`100` RPD/window, `8,000` TPM — `79/100` requests remaining after our test).
2. **`openrouter` (`openrouter/free`) SECOND (failover):** Returns HTTP 200 reliably at `$0` cost when Groq hits rate limits, even though Uzbek quality and speed are much weaker (and consider pinning a stronger verified `:free` model later instead of random `openrouter/free`).
3. **`gemini` (`gemini-3.8-flash`) THIRD (fallback):** Currently returning `HTTP 503` and `30 s` timeouts during real generation despite passing `GET /models` health probes (`432 ms`). Do NOT place Gemini ahead of Groq or OpenRouter until Google stabilizes `gemini-3.8-flash` (or a different free Gemini model is tested and verified).

## 3. Temporary Override Cleanup Verified

- Default priority in `bridge/ai/provider-config.mjs` remains unchanged: `openrouter,groq,gemini,ollama-local,ollama-cloud`.
- No `.env` or source files were modified.
- `process.env.JARVIS_PROVIDER_PRIORITY` confirmed `<unset>` after the benchmark exited.
