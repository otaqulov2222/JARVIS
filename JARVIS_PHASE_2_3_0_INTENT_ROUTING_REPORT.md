# JARVIS Phase 2.3.0 — Intent Routing & Provider Optimization Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (`60/60` core acceptance cases passed; `0` false tool calls on capability/conversation/memory queries)

---

## 1. Separated Intent Classes Implemented

Updated [bridge/language/language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) (matching both normalized Latin `lower` and original Cyrillic `rawLower`, fixing JS `\b` on Cyrillic!):

| Intent Class | Trigger Examples | Tool Access | LLM Needed? |
|---|---|---|---|
| `capability_query` | `"Nimalar qila olasan?"`, `"Sen kimsan?"`, `"Что ты умеешь?"`, `"What can you do?"` | **NONE** (`tools: []`) | No (`< 5 ms` local truthful answer) |
| `greeting` | `"Salom JARVIS."`, `"Assalomu alaykum, JARVIS."`, `"Hello JARVIS."` | **NONE** (`tools: []`) | No (`< 5 ms`) |
| `memory_recall` | `"Oldingi gapimni esla."`, `"Nima dedim?"`, `"What did I say?"`, `"Что я сказал раньше?"` | **NONE** (`tools: []`) | No (`< 5 ms` verbatim recall) |
| `followup` | `"Davom et."`, `"Shuni tushuntirib ber."`, `"Continue."`, `"Продолжи."` | **NONE** (`tools: []`) | Yes (with full conversation context) |
| `system_inspect` | `"Kompyuterimda qancha RAM bor?"`, `"Сколько у меня оперативной памяти?"`, `"How much RAM do I have?"` | Read-only **`system_info`** ONLY | No (`< 10 ms`, zero `win_focus_window`!) |
| `open_resource` | `"Telegramni och."`, `"Open Cursor."`, `"Antigravity dasturini och."` | Verified **`T1_STANDING`** `open_approved_app` | No (fast deterministic) |
| `telegram_send` | `"Telegramda Akmalga yubor..."`, `"Saved Messages..."` | Scoped `telegram_send_message` (bulk/missing blocked) | No (clarifies if missing/bulk) |
| `stop_speaking` | `"To'xta, jim."`, `"Stop speaking."` | **NONE** | No (`< 5 ms`) |
| `conversation` | `"Qandaysan?"`, `"Bugun havo yaxshimi?"` | **NONE** (`tools: []`!) | Yes (tool-free, cannot hallucinate OS calls!) |

---

## 2. Reasoning & Free-Provider Findings (No Model Downloads)

Live `GET /providers` measurement:
- `openrouter` (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`): **`18,394 ms`**
- `groq` (`openai/gpt-oss-120b`): **`429 ms`** (`43×` faster)
- `gemini` (`gemini-3.8-flash`): **`326 ms`** (`56×` faster)

Updated [bridge/language/uzbek-prompt.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/uzbek-prompt.mjs):
- Added `RUSSIAN_SYSTEM_PROMPT`.
- Explicitly forbade Windows tools on greetings, capability questions, general Q&A, and read-only telemetry.
- Preserved `FREE_ONLY=true` and `ALLOW_PAID_MODELS=false`.
