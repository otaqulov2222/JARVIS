# JARVIS Phase 2.3.8 — UIA Tree Audit Report

**Date:** 2026-12-24  
**Observed Live Evidence (from owner Default desktop):**
- `pid`: `31840`, `hwnd`: `3605588`
- `windowTitle`: `"Избранное - (36)"`, `normalizedWindowTitle`: `"избранное"`
- Previous classifier output: `activeHeaderFound: "Развернуть"`, `chatHeaders: 0`, `otherHeaderLabels: 4`, `chatListMatches: 0`, `verified: false`, `code: "wrong_active_chat"`.

## 1. Why `Развернуть` Was Selected

1. **`GENERIC_CHROME_LABEL_RE` missed Russian `развернуть` (Maximize/Expand)**, `восстановить` (Restore), `меню`, `ещё`, `позвонить`, `назад`, `выбрать`, etc.
2. **Parent hierarchy (`parentChain`) was not collected** by `verifyRecipient()`, so `TitleBar`, `MenuBar`, and `ToolBar` descendants entered `chat_header` candidate evaluation.
3. **Top-right window caption buttons** (`relY < 0.065 && relX > 0.80`) were not excluded by geometry.
4. **Pure numeric unread counters** (e.g., `36`, `(36)`) were not excluded.

## 2. Raw UIA Tree Dumper Created

Created [`scripts/dump-telegram-uia.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/dump-telegram-uia.mjs) (strictly read-only, omits long message texts for privacy) capturing:
- `Name`, `ControlType`, `AutomationId`, `ClassName`, `BoundingRectangle`, `parentChain`, `IsOffscreen`, `IsControlElement`, `IsContentElement`, `hasTextPattern`, `hasValuePattern`.
- Saves full JSON audit to `C:\Users\VAKSINA\.jarvis\telegram-uia-audit.json`.

> **Honest note:** Agent shell runs on isolated desktop `exebox-JFLV5WSGUAAISGQPA25BCMWDGR`; the raw Qt UIA tree of `PID 31840 / HWND 3605588` must be dumped from the owner's unlocked `Default` desktop.
