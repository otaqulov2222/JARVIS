# JARVIS Phase 2.3.7 — Multilingual Chat Detection Report

**Date:** 2026-12-24  
**Scope:** Root cause and strict multilingual normalization for Telegram self-chat (`Saved Messages` / `Избранное` / `Saqlangan xabarlar` / `Сақланган хабарлар`).

## 1. Root Cause Found

1. The previous error string in `telegram-adapter.mjs` displayed `plan.contact` (`"Saved Messages"`) even when Russian Telegram displayed **`Избранное`** (`windowTitle: "Избранное - (32)"`).
2. Matching ran inside PowerShell using unrestricted substring `$nmLow.Contains($al)` with no Unicode NFC normalization, no trailing unread-count suffix stripping (`(32)` / `- (32)`), and no UIA region separation between the active chat header and the left chat list.

## 2. Explicit Multilingual Normalization (`normalizeChatLabel`)

Implemented in [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs):
- Unicode **NFC** normalization (`.normalize('NFC')`).
- Strips **only** trailing unread-count suffixes matching `/\s*(?:[-–—]\s*)?\(\s*\d+\s*\)\s*$/u` (e.g., `(32)`, `- (32)`).
- Collapses repeated whitespace, trims, lowercases.
- Approved exact self-chat set: `saved messages`, `избранное`, `saqlangan xabarlar`, `сақланган хабарлар`.
- **Zero unrestricted substring matching:** `"Избранное 2"`, `"Избранное - группа"`, `"My Saved Messages"`, and `"Saved Messages Backup"` are ALL rejected.
