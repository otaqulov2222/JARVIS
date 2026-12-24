# JARVIS Phase 2.3.9 — Active Chat Verification Report

**Date:** 2026-12-24  
**Function:** `verifyTelegramActiveChatMultiSignal()` in [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs)

## 1. All 8 Required Signals (A–H)

| Signal | Condition | Failure Code |
|---|---|---|
| **A** | Verified `Telegram.exe` path & current PID > 0 | `target_pid_mismatch` |
| **B** | Valid HWND owned by that verified PID | `target_pid_mismatch` |
| **C** | Exact normalized `GetWindowTextW` title matching approved alias (`saved messages`, `избранное`, `saqlangan xabarlar`, `сақланган хабарлар`) — no substring | `wrong_active_chat` |
| **D** | **Exactly one** visible `HistoryView::ChatWidget` in the verified main window | `missing_active_chat_pane` / `ambiguous_chat_pane` |
| **E** | Visible `HistoryView::TopBarWidget` inside that same `ChatWidget` | `missing_active_chat_pane` |
| **F** | Visible `HistoryView::ListWidget` inside that same `ChatWidget` | `missing_active_chat_pane` |
| **G** | Visible non-password `Edit` input field inside that same `ChatWidget` | `missing_active_chat_pane` |
| **H** | No active `*SearchWidget*` overlay inside that `ChatWidget` | `search_overlay_active` |

## 2. TopBarWidget Exclusion Fix

Added explicit exclusions for Telegram's Russian/English/Uzbek `TopBarWidget` buttons:
- `поиск сообщений`, `меню чата`, `информация`, `назад`
- `search messages`, `chat menu`, `info`, `back`
- `xabarlarni qidirish`, `chat menyusi`, `ma'lumot`, `orqaga`

`Поиск сообщений` can no longer be reported as an active chat header.
