# JARVIS Phase 2.3.5 — Telegram Execution Report

**Date:** 2026-12-24  
**Scope:** Intent/slot extraction fixes, dry-run verification, and honest live Saved Messages status.

## 1. Fixed Uzbek Contact Intent & Slot Extraction

- [`bridge/language/language-router.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs#L78-L84): Added `kontakt\w*` / `контакт\w*` and `deb\b` cues so `"Kozim aka SHERIK kontaktiga yoz salom deb"` routes to **`intent = 'telegram_send'`** even without the literal word `"telegram"`.
- [`bridge/language/slot-extractor.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/slot-extractor.mjs#L102-L120): Added Uzbek multi-word contact patterns extracting:
  - `"Kozim aka SHERIK kontaktiga yoz salom deb"` → `contact: "Kozim aka SHERIK"`, `message: "salom"`, `ambiguityStatus: "clear"`.
  - `"SHERIK kontaktiga salom deb yoz"` → `contact: "SHERIK"`, `message: "salom"`, `ambiguityStatus: "clear"`.

## 2. Preserved Scoped Permissions (`GET http://127.0.0.1:8787/permissions` on `PID 29640`)

- `allowWrites: false`
- `telegramDirectSend: true` (`TELEGRAM_DIRECT_SEND: true`)
- `APP_CONTROL: true`
- Normal `FILE_*` operations (`FILE_READ..FILE_DELETE_RECOVERABLE`, `WORKSPACE_EDIT`): `true`
- `SHELL_EXECUTION: false`, `FILE_DELETE_PERMANENT: false`, `DEVICE_CONTROL: false`, `ADMIN_SYSTEM_CONTROL: false`.

## 3. Dry-Run vs Controlled Live Saved Messages Status

| Test | Result | Details |
|---|---|---|
| **Test C — Telegram dry run (`SHERIK` / `salom`)** | **PASS** | `ok: true`, `decision: "telegram_direct_send_approved"`, `verified: false`, `dryRun: true`, `contact: "SHERIK"`, live send script **not** called. |
| **Test D — Controlled live Saved Messages delivery** | **NOT EXECUTED FROM AGENT SHELL** | Agent shell runs on isolated desktop `exebox-NK32F4MVWLVY6W5XXTEC755ZRB`, NOT the owner's `Default` desktop. Additionally, `TelegramAdapter.sendMessage()` intentionally stops at `recipient_verified` (`verified: false`) until exact Qt message-box selector & sent-bubble verification are confirmed — **no fake delivery claim was made.** |
| Real contacts contacted during tests | **0** | Strict safety preserved. |
