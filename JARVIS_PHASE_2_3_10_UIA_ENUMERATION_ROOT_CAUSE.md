# JARVIS Phase 2.3.10 — UIA Enumeration Root Cause Report

**Date:** 2026-12-24  
**Observed Live Evidence (PID `25752`, HWND `3933204`):**
- Saved Messages open: `A, B, C, H: true`, `D, E, F, G: false`, `chatWidgetCount: 0`, `verified: false`.
- Ordinary contact open: `C: false`, `verified: false` (correctly rejected).
- Saved Messages reopened: `A, B, C, H: true`, `D, E, F, G: false`, `chatWidgetCount: 0`, `verified: false`.

## 1. Exact Root Cause

In Phase 2.3.9, `TelegramAdapter.verifyRecipient()` searched using:
```powershell
if ($cls -eq 'HistoryView::ChatWidget' -and -not $c.IsOffscreen) { ... }
```
Telegram Desktop Qt exposes its widget hierarchy inside **`AutomationId`** (e.g. `MainWidget.class HistoryView::ChatWidget`, `...HistoryView::TopBarWidget`, `...Ui::ElasticScroll.class HistoryView::ListWidget`, `...Ui::InputField`), **NOT** necessarily in `ClassName`. Because `ClassName` did not equal `'HistoryView::ChatWidget'`, `chatWidgetCount` returned `0`, preventing the inner search for `TopBarWidget`, `ListWidget`, and `InputField` from running (`D–G: false`).

## 2. Secondary Structural Improvement

Phase 2.3.9 also ran a second nested `FindAll()` query inside the matched `ChatWidget` instead of resolving all A–H signals from a single snapshot. Phase 2.3.10 replaces that with **one single UIA snapshot** (`FindAll(TreeScope.Descendants, TrueCondition)` once, up to `1200` nodes) and immediately revalidates `IsWindow`, `GetWindowThreadProcessId`, and `GetWindowTextW` before returning (`snapshot_changed` if anything moved mid-snapshot).
