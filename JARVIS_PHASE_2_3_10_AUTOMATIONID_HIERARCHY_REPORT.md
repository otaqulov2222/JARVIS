# JARVIS Phase 2.3.10 — AutomationId Hierarchy Report

**Date:** 2026-12-24  
**Function:** `extractTelegramPaneEvidenceFromSnapshot(nodes)` in [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs)

## 1. Exact Ancestry Resolution Rules

| Signal | Match Pattern (`AutomationId` suffix OR `ClassName`) | Scope |
|---|---|---|
| **D — Active `ChatWidget`** | `/(?:^|[.\s])HistoryView::ChatWidget$/` | Single visible (`!isOffscreen`) `ChatWidget` in verified main HWND (`count === 1`) |
| **E — `TopBarWidget`** | `/(?:^|[.\s])HistoryView::TopBarWidget$/` | Must descend from that exact `ChatWidget`'s `AutomationId` prefix or `parentAutomationId` |
| **F — `ListWidget`** | `/(?:^|[.\s])HistoryView::ListWidget$/` | Must descend from that exact `ChatWidget` |
| **G — `InputField`** | `/(?:^|[.\s])Ui::InputField$/` (or non-password `Edit` with `Input` in `AutomationId`) | Must descend from that exact `ChatWidget` |
| **H — No Search Overlay** | `/SearchWidget/i` absent | Checked inside that same `ChatWidget` |

- Controls belonging to a different `ChatWidget` prefix are **strictly ignored**.
- `parentChain` control-type text (`Group < Window`) is never used for class hierarchy matching.
- Pre/post `IsWindow`, `PID`, and `GetWindowTextW` comparison detects mid-snapshot switches (`code: "snapshot_changed"`).
