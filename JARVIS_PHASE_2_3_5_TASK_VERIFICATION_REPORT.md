# JARVIS Phase 2.3.5 — Task Verification Report

**Date:** 2026-12-24  
**Scope:** Canonical structured tool validation, textual `<tool_call>` blocking, UI defense-in-depth, and honest task state transitions.

## 1. Safety Gates Added (`bridge/ai/orchestrator.mjs`)

1. **`validateStructuredToolCall(call, toolRegistry)`:**
   - Rejects unknown/unregistered tool names (`unregistered_tool`).
   - Rejects non-object arguments (`invalid_tool_args`) and malformed JSON payloads carrying `_raw` (`malformed_tool_args`).
   - Rejects missing schema `required` parameters (`missing_required_param`).
   - Preserves original `call.id` (`toolCallId`) when passing results back into the reasoning loop.
2. **`detectTextualToolCallMarkup(text)`:**
   - Detects `<\s*\/?\s*tool_call\b`, `<\s*function\s*=`, `<\s*parameter\s*=` in plain assistant `content`.
   - **Never executes** arbitrary XML, code, shell commands, or unregistered functions extracted from model text.
   - **Never marks `taskState = COMPLETED`** — transitions explicitly to **`TASK_STATES.FAILED`**, sets `blockedTextualToolCall: true`, logs failure summary, and returns a clean Uzbek notice (`"Amal bajarilmadi: model strukturalangan vosita chaqiruvi o‘rniga matnli <tool_call> ko‘rinishini qaytardi."`).
3. **UI defense-in-depth (`src/ui/shared/SafeMarkdown.tsx`):**
   - Strips any raw `<tool_call>...</tool_call>` block before rendering and displays `[Vosita chaqiruvi bajarilmadi: noto‘g‘ri matnli format bloklandi.]` instead.

## 2. Verification Matrix (Strictly Separated)

| Test | Type | Result |
|---|---|---|
| **Test A — `diagnostic_echo` structured tool call** | Integration harness | **PASS** — allowlist → schema check → execute → `toolCallId: "fc_diag_01"` preserved → final Uzbek reply → `taskState: COMPLETED`. |
| **Test B — Raw `<tool_call>` XML in `content`** | Security unit test | **PASS** — blocked, `taskState: FAILED`, `blockedTextualToolCall: true`, `execCalled: false`, raw `<function=` absent from reply. |
| Unregistered / `_raw` / missing-required structured call | Security unit test | **PASS** — rejected with `unregistered_tool`, `malformed_tool_args`, `missing_required_param`. |
| Real Groq live trace (`openai/gpt-oss-120b`) | Live cloud API trace | **PASS** — returned native `tool_calls` (`telegram_send_message` + `diagnostic_echo`) with `hasXmlTagInContent: false`. |
