# JARVIS Phase 2.3.5 — Tool-Call Root Cause Report

**Date:** 2026-12-24  
**Observed Live Input:** `"Kozim aka SHERIK kontaktiga yoz salom deb"`  
**Observed Live Output:** Raw `<tool_call><function=telegram_send_message><parameter=message>salom</parameter><parameter=contact>SHERIK</parameter></function></tool_call>` shown in assistant chat instead of executing a real Telegram send.

## 1. Exact Classification: **Case B (via failover)**

The live failure was **a 4-step chain proven by real Groq & OpenRouter traces** (NOT guessed):

1. **Intent misclassification (`bridge/language/language-router.mjs:80`):**  
   The regex required literal `telegram` / `saved messages` and missed **`kontaktiga`**. So `"Kozim aka SHERIK kontaktiga yoz salom deb"` was classified as `intent = 'conversation'` (`TOOL_FREE_INTENTS`).
2. **Zero tool schemas passed (`tools: []`):**  
   Because `conversation` is in `TOOL_FREE_INTENTS`, `AgentOrchestrator` withheld all `toolSchemas` (`tools: []`) from Groq — while `uzbek-prompt.mjs` still explicitly named `telegram_send_message`.
3. **Groq rejected the tool attempt and failed over (`failoverAllowed: true`):**  
   Real Groq trace (`openai/gpt-oss-120b`, `tools: []`):
   ```json
   {"provider":"groq","model":"openai/gpt-oss-120b","ok":false,"code":"provider_error","message":"groq: Tool choice is none, but model called a tool","failoverAllowed":true}
   ```
   Live `GET /providers` on `PID 29640` corroborated this directly: `groq: req/ok/err = 8/5/3`, `openrouter: req/ok/err = 4/4/0 (lat=20,725 ms)`.
4. **OpenRouter fallback emitted raw `<tool_call>` XML as plain text in `content` (Case B):**  
   With `tools: []`, the OpenRouter free model fell back to emitting `<tool_call><function=telegram_send_message>...</function></tool_call>` literally inside `content`, which was displayed unguarded.

## 2. Proof That Groq Native Tool Calling Actually Works

Real Groq trace with `tools: [telegram_send_message]` attached:
```json
{
  "provider": "groq",
  "model": "openai/gpt-oss-120b",
  "ok": true,
  "finishReason": "tool_calls",
  "rawDeltaToolCalls": 1,
  "normalizedToolCalls": [
    {
      "id": "fc_a57f141c-1ff5-45b7-b26c-324000be3a14",
      "name": "telegram_send_message",
      "arguments": { "contact": "Kozim aka SHERIK", "message": "salom" }
    }
  ],
  "hasXmlTagInContent": false,
  "contentPreview": "",
  "usage": { "promptTokens": 1178, "completionTokens": 110, "totalTokens": 1288 }
}
```
Groq returned **native structured `tool_calls`**, ZERO XML in `content`, exact multi-word contact **`"Kozim aka SHERIK"`**, and exact message **`"salom"`**.
