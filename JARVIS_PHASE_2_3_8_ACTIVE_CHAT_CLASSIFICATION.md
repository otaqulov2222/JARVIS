# JARVIS Phase 2.3.8 — Active Chat Classification Report

**Date:** 2026-12-24  
**Updated Module:** [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs#L89-L265)

## 1. Strict Exclusion Layers Added

1. **Parent-chain filter (`EXCLUDED_PARENT_CHAIN_RE`):** excludes any descendant of `TitleBar`, `MenuBar`, or `ToolBar`.
2. **Control-type filter (`EXCLUDED_HEADER_CONTROL_TYPES_RE`):** excludes `titlebar`, `menubar`, `menuitem`, `toolbar`, `scrollbar`, `separator`, `thumb`, `status`, `tooltip`, `edit`, `listitem`, `treeitem`.
3. **Top-right caption-button zone:** excludes controls in `relY < 0.065 && relX > 0.80` (Windows Minimize/Maximize/Close buttons).
4. **Multilingual chrome label filter (`GENERIC_CHROME_LABEL_RE`):** explicitly excludes `развернуть`, `свернуть`, `восстановить`, `закрыть`, `меню`, `поиск`, `ещё`, `назад`, `позвонить`, `expand`, `collapse`, `maximize`, `minimize`, `restore`, `close`, `menu`, `search`, `more`, `back`, `call`, `attach`, `emoji`, `stickers`, `send`, `voice`, `settings`, Uzbek equivalents, and pure unread counters (`/^\(?\d+\)?$/`).
5. **Exact normalized active-header check:** matches ONLY approved aliases (`saved messages`, `избранное`, `saqlangan xabarlar`, `сақланган хабарлар`) inside the right-hand active chat pane top band (`relX ∈ [0.25, 0.88]`, `relTop ∈ [-0.02, 0.16]`).
6. **Honest fallback when Qt hides the header:** returns `verified: false, code: "missing_chat_header"` (never misreports `Развернуть` as `wrong_active_chat`, never accepts `windowTitle` alone!).

## 2. Diagnostic Output Enhancement

- `verifyRecipient()` now collects `parentChain` and `className` for every sampled UIA node (up to `300`).
- `regionCounts` now reports `ignoredChromeControls`.
- `wrong_active_chat` now includes `activeHeaderControlType` alongside `activeHeaderFound`.
