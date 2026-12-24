# JARVIS — Telegram Saved Messages Failure Investigation & Fix Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED (CODE, TESTS & DRY-RUN PLAN)`** — **No real message sent (`telegramSent: false`); STOP awaiting owner confirmation.**  
**Security Posture:** `telegramDirectSend: true`, `allowWrites: false`, `freeOnly: true`, `groqSttEnabled: false`, `C:` only.

---

## 1. Exact Root Causes (Reproduced With Live Evidence)

### Bug 1 — `"orqaliga nima deb yozay?"` (Slot Extractor Collision + Missing Self-Chat Support)

Reproducing the exact owner command before the fix yielded:

```json
{
  "input": "Telegramni och, Saved Messages bo'limiga quyidagi xabarni yubor: JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti.",
  "intent": "telegram_send",
  "params": { "app": "Telegram", "contact": "orqali" },
  "ambiguity": "missing_message",
  "clarification": "orqaliga nima deb yozay?"
}
```

Three defects combined to produce this:
1. `bridge/language/slot-extractor.mjs` did not split the **directive header** from the **colon-delimited exact message body** first.
2. The fallback case-insensitive `contactMatch` regex searched the **entire string** (including the message body after `:`) and matched `"Telegram orqali"`, capturing `"orqali"` as a contact name because `"orqali"` was absent from `skipWords`.
3. Neither `language-router.mjs` nor `telegram-adapter.mjs` recognized `Saved Messages` / `Saqlangan xabarlar` / `O'zimga` / `O'zimning xabarlarim` as a first-class self-chat recipient (`Saqlangan xabarlarga ...` previously fell into `intent: "conversation"`).

### Bug 2 — Duplicate Clarification Response

Inspected `C:\Users\VAKSINA\.jarvis\memory.json` (`taskHistory`):

```json
{ "at": 1798095604546, "intent": "telegram_send", "provider": "local-fast", "model": "deterministic-router", "tools": [], "status": "ok", "summary": "orqaliga nima deb yozay?" }
{ "at": 1798095615983, "intent": "telegram_send", "provider": "local-fast", "model": "deterministic-router", "tools": [], "status": "ok", "summary": "orqaliga nima deb yozay?" }
```

- Timestamp delta: **`11,437 ms` (11.4 seconds apart)**.
- The orchestrator, bridge, and HUD did **NOT** emit duplicate callbacks from a single task; **two separate user requests** arrived 11.4 seconds apart (re-submitted after the confusing clarification).
- As extra hardening, added a **`2,500 ms` rapid-duplicate request deduplication guard** (`lastAcceptedAskText` / `lastAcceptedAskAt`) in [bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs) so accidental double-Enter or double STT emits return `duplicateSuppressed: true` instead of executing two tasks.

---

## 2. Files Changed & Backups

Backups saved under `C:\Users\VAKSINA\.jarvis\backups\saved-messages-fix\`.

- [bridge/language/slot-extractor.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/slot-extractor.mjs):
  - Splits directive header from exact colon-delimited message body **before** contact extraction (preserving embedded colons like `"JARVIS test: ..."` verbatim!).
  - Added first-class `SELF_CHAT_RE` (`Saved Messages`, `Saqlangan xabarlar`, `O'zimga`, `O'zimning xabarlarim`, `Избранное`, `Сақланган хабарлар`, `Ўзимга`) setting `isSelfChat: true`, `recipientType: 'self'`, `contact: 'Saved Messages'`, and `selfChatAliases`.
  - Expanded `skipWords` with `'orqali'`, `'quyidagi'`, `'xabarni'`, `'saved'`, `'messages'`, `'saqlangan'`, etc.
- [bridge/language/language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs):
  - Detects `telegram_send` for Saved Messages / self-chat phrases even without repeating `"Telegram"`.
  - Passes immutable `rawTranscript` into `extractParameters()` so exact message casing/punctuation is preserved verbatim.
  - Clear self-chat ambiguity wording (`"Saqlangan xabarlarga nima deb yozay?"` only when message is truly missing).
- [bridge/windows/telegram-adapter.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs):
  - Added `isSelfChatRecipient()` and first-class self-chat resolution in `validateTelegramMessageRequest()` and `prepareMessage()` (`matchType: 'self_chat'`, `recipientType: 'self'`). Never treats Saved Messages as an unknown ordinary contact.
- [bridge/ai/orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs) & [bridge/ai/tool-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs):
  - Threaded `isSelfChat` cleanly into `telegram_send_message` and `telegram_prepare_message`.
- [bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs):
  - Added `2,500 ms` duplicate ask suppression guard.
- [test/phase-2210.test.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/phase-2210.test.mjs):
  - Added unit tests for exact owner Saved Messages prompt, `Saqlangan xabarlar`, `O'zimga`, `O'zimning xabarlarim`, and `validateTelegramMessageRequest` self-chat handling.

---

## 3. Exact Dry-Run Plan Evidence (Zero Message Sent)

```json
{
  "intent": "telegram_send",
  "ambiguityStatus": "clear",
  "clarificationQuestion": null,
  "extractedParameters": {
    "app": "Telegram",
    "contact": "Saved Messages",
    "recipientType": "self",
    "isSelfChat": true,
    "selfChatAliases": ["Saved Messages", "Избранное", "Saqlangan xabarlar"],
    "message": "JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti."
  },
  "dryRunPlan": {
    "ok": true,
    "stage": "plan",
    "state": "completed",
    "verified": false,
    "appRegistered": true,
    "exePath": "C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe",
    "contact": "Saved Messages",
    "recipientType": "self",
    "isSelfChat": true,
    "message": "JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti.",
    "messageLength": 66,
    "matchType": "self_chat",
    "permissionRequired": "TELEGRAM_DIRECT_SEND"
  },
  "permissionCheck": {
    "approved": true,
    "decision": "telegram_direct_send_approved",
    "policyTier": "TELEGRAM_DIRECT_SEND"
  },
  "allowWrites": false,
  "telegramSent": false
}
```

---

## 4. Test Verification Results

- **`node --test test/phase-2210.test.mjs`:** **`6 PASS, 0 FAIL`**
- **Targeted regression (`brain-protocol`, `phase-228`, `uzbek-intelligence`, `windows-control`):** **`28 PASS, 0 FAIL`**

---

## 5. Exact Planned Send (STOP — Awaiting Owner Confirmation)

- **Planned Recipient:** `Saved Messages` (`recipientType: "self"`, Telegram Desktop self-chat)
- **Planned Exact Message (`66` chars):**
  `JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti.`
- **Authorization:** `TELEGRAM_DIRECT_SEND` = **`true`** (`allowWrites` remains **`false`**)
- **Honest delivery limitation:** `TelegramAdapter.sendMessage()` currently verifies the Telegram HWND/PID and UIA tree without fabricating sent-bubble proof (`verified: false` until actual sent-bubble UIA confirmation is added/observed).
- **Note before live test:** Restart your `Default`-desktop Bridge once via [scripts/start-bridge-interactive.ps1](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/start-bridge-interactive.ps1) so the fixed slot extractor, self-chat resolver, and duplicate guard are active live.
