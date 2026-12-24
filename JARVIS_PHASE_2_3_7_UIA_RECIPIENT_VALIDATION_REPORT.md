# JARVIS Phase 2.3.7 — UIA Recipient Validation Report

**Date:** 2026-12-24  
**Helper:** `verifyTelegramRecipientFromUia()` in [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs)

## 1. Region Classification Rules

| Region | Classification Rule | Allowed to Verify Recipient? |
|---|---|---:|
| `search_field` | `Edit` in upper-left sidebar (`relX < 0.40 && relY < 0.22`) | **NO** |
| `message_input` | `Edit` in lower-right chat pane (`relX >= 0.25 && relY > 0.72`) | **NO** |
| `chat_list` | Left sidebar (`relX < 0.30`) or `ListItem`/`TreeItem` with `relX < 0.42` | **NO** (`recipient_in_chat_list_only`) |
| `chat_header` | Non-`Edit`, non-`ListItem`, non-offscreen in right pane top band (`relX >= 0.25`, `relTop <= 0.16`) | **YES (exact normalized alias only)** |
| `windowTitle` alone | Checked for cross-check (`headerMatchesWindowTitle`) only | **NO** (`missing_chat_header`) |

## 2. Acceptance Matrix Verified (`test/phase-237-multilingual-recipient.test.mjs`)

| # | Scenario | Expected | Result |
|---|---|---|---|
| 1 | Russian `Избранное` (title `Избранное - (32)`) | `verified: true`, `state: "completed"` | **PASS** |
| 2 | English `Saved Messages` | `verified: true`, `state: "completed"` | **PASS** |
| 3 | Uzbek `Saqlangan xabarlar` | `verified: true`, `state: "completed"` | **PASS** |
| 4 | Header with unread count `Избранное (32)` | `verified: true`, `normalizedHeader: "избранное"` | **PASS** |
| 5 | Similar but wrong name (`Избранное 2`) | `verified: false`, `code: "wrong_active_chat"` | **PASS** |
| 6 | Saved Messages ONLY in chat list | `verified: false`, `code: "recipient_in_chat_list_only"` | **PASS** |
| 7 | Another chat selected (`Kozim aka SHERIK`) | `verified: false`, `code: "recipient_in_chat_list_only"` | **PASS** |
| 8 | Missing UIA header (even with matching `windowTitle`) | `verified: false`, `code: "missing_chat_header"` | **PASS** |
| 9 | Ambiguous two self-chat headers | `verified: false`, `code: "ambiguous_chat_header"` | **PASS** |
