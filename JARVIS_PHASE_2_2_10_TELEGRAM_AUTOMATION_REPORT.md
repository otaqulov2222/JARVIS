# JARVIS Phase 2.2.10 — Scoped Telegram Desktop Automation Report

**Date:** 2026-12-24  
**Status:** `VERIFIED (CODE & UNIT TESTS)` / `NEEDS LIVE OWNER OPT-IN & DEFAULT-DESKTOP SEND TEST`  
**Global `ALLOW_WRITES`:** Remains **`false`** (never globally enabled!).

## 1. Permission Architecture (`TELEGRAM_DIRECT_SEND`)

Implemented in [bridge/windows/telegram-adapter.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs), [bridge/ai/approval-engine.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/approval-engine.mjs), [bridge/ai/tool-registry.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/tool-registry.mjs), [bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs), and [bridge/server.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/server.mjs):

- **Permission flag:** `TELEGRAM_DIRECT_SEND` (default **`false`**, persisted independently in `C:\Users\VAKSINA\.jarvis\permissions.json`).
- **Independently revocable endpoints (loopback only):**
  - `GET /permissions` — shows `allowWrites: false`, `standingT1Apps`, `telegramDirectSend`, `freeOnly: true`, `groqSttEnabled: false`.
  - `POST /permissions/telegram` — `{ "enabled": true | false }` (instantly grants or revokes without touching global `ALLOW_WRITES`).
- **Strict isolation:** Even when `TELEGRAM_DIRECT_SEND=true`, `win_mouse_action`, `win_keyboard_action`, and `workspace_write_file` remain **hard-blocked** (`blocked_read_only`) while `ALLOW_WRITES=false`.

## 2. Safety & Recipient Verification Pipeline

1. **Intent & Slot Parsing:** `"Telegramdan Akmalga salom deb yoz."`, `"Telegramni och va Akmalga salom deb yubor."`, and Cyrillic `"Телеграмдан Акмалга салом деб ёз."` extract exact `contact` and `message`.
2. **Disambiguation & Refusal Gates (`validateTelegramMessageRequest`):**
   - Rejects missing recipient (`missing_recipient`) → asks Uzbek clarification.
   - Rejects empty/too-long (`> 500` chars) message.
   - Rejects bulk/group/channel sends (`bulk_or_group_blocked`) — never broadcasts automatically.
   - Rejects ambiguous partial matches (`ambiguous_contact`) — lists candidates and stops.
3. **Win32/UIA Target Binding (`TelegramAdapter.sendMessage`):**
   - Verifies exact `Telegram.exe` process, real `HWND`, `Default` desktop (`desktopMatchesInput === true`), and foreground focus before inspecting the UIA tree.
   - Refuses to proceed if recipient header cannot be matched in UIA (`recipient_not_verified`).
   - **Honesty invariant:** Never claims `verified: true` without actual sent-bubble observation (returns `state: 'completed', verified: false` with diagnostic note).

## 3. Registered Tools

- `telegram_prepare_message` (`risk: 'low'`, read-only plan & disambiguation).
- `telegram_send_message` (`policyTier: 'TELEGRAM_DIRECT_SEND'`, opt-in standing permission or explicit human approval).

## 4. Live Activation Step Required From Owner

Because the owner's `Default`-desktop Bridge was already running prior to these edits, press `Ctrl+C` in that PowerShell terminal and re-run [scripts/start-bridge-interactive.ps1](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/start-bridge-interactive.ps1) to load `/permissions`, `telegram_send_message`, and fast deterministic routing live.
