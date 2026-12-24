# JARVIS Phase 2.3.5 — Provider Adapter Report

**Date:** 2026-12-24  
**Scope:** Native structured `tool_calls` normalization across Groq, OpenRouter, and Gemini adapters.

## 1. Live Provider Traces (Real Cloud Responses, Zero Secrets)

| Trace | Provider / Model | Tools Attached | Outcome | Raw `tool_calls` | XML in `content` |
|---|---|---|---|---:|---:|
| `GROQ_CASE1_NO_TOOLS` | `groq` / `openai/gpt-oss-120b` | `[]` | `provider_error`: `"Tool choice is none, but model called a tool"` | 0 | `false` |
| `GROQ_CASE2_WITH_TG_TOOL` | `groq` / `openai/gpt-oss-120b` | `[telegram_send_message]` | `200 OK`, `finishReason: "tool_calls"`, `contact: "Kozim aka SHERIK"`, `message: "salom"` | **1** | **`false`** |
| `GROQ_CASE3_WITH_DUMMY_TOOL` | `groq` / `openai/gpt-oss-120b` | `[diagnostic_echo]` | `200 OK`, `finishReason: "tool_calls"`, `value: "test_ok"` (`49` compl tokens) | **1** | **`false`** |
| `OPENROUTER_NO_TOOLS_FALLBACK` | `openrouter` / `openrouter/free` | `[]` | `quota_exhausted` (`openrouter: free quota exhausted.`) | 0 | N/A |

## 2. Canonical Tool-Call Handling & Prompt Hardening

- **Groq & OpenRouter SSE adapter (`bridge/ai/providers/openrouter.mjs`):** Already accumulates `delta.tool_calls` into canonical `{ id, name, arguments }` with zero XML injection. Verified live against `openai/gpt-oss-120b`!
- **Gemini adapter (`bridge/ai/providers/gemini.mjs`):** Existing unit tests pass (`Gemini adapter uses x-goog-api-key header and normalizes functionCall SSE`).
- **System prompt tool-availability separation (`bridge/language/uzbek-prompt.mjs`):**  
  Added `toolsAvailable` parameter. When `toolsAvailable === false`, the prompt explicitly tells the model **no tools are attached**, to reply in plain natural text only, and **never** emit `<tool_call>` XML markup. When `toolsAvailable === true`, it instructs the model to use native structured `tool_calls` only.
