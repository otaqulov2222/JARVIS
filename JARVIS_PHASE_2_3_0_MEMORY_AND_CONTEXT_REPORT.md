# JARVIS Phase 2.3.0 — Conversation Memory & Context Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (`15` consecutive contextual/memory turns verified in 60-case benchmark)

---

## 1. Separated Memory Domains ([bridge/ai/memory.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/memory.mjs))

1. **Current turn context:** per-turn `taskId`, `langTurn`, `outputLanguage`, `rawTranscript`.
2. **Recent conversation history:** `this.conversation` (bounded to `60` messages, passed verbatim to reasoning models).
3. **Rolling summary of older turns (NEW):** `this.rollingSummary` (last `12` concise evicted user requests appended to `buildContextBlock()` so older decisions are preserved when history trims!).
4. **Long-term preferences & project context:** persisted redacted JSON (`preferences`, `projectContext`, secret-scrubbed).
5. **Task execution history:** `this.taskHistory` recording canonical `TASK_STATES` (`COMPLETED`, `FAILED`, `CANCELLED`).

---

## 2. Verified Continuity Capabilities

- Added `getRecentUserMessages({ skipLatest, limit })`.
- `"Oldingi gapimni esla."` / `"Nima dedim?"` / `"Remember what I said."` / `"Что я сказал раньше?"` deterministically retrieve the actual prior user statement verbatim.
- When no earlier user message exists in the session, JARVIS **honestly** replies that there is no earlier message (never invents).
- 15-turn consecutive memory test verified `VaksinaMed` and `Node.js` recalled accurately with **`>= 20`** stored messages retained and zero false tool calls.
