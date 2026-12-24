# JARVIS Phase 2.3.9 — Window Title Root Cause Report

**Date:** 2026-12-24  
**Scope:** Exact root cause of the leading `?` before `Избранное` in native HWND window titles.

## 1. Root Cause Found

All three Windows helpers (`telegram-adapter.mjs` `verifyRecipient()`, `telegram-adapter.mjs` `sendMessage()`, and `app-registry.mjs`) declared Win32 `GetWindowText` / `GetWindowTextLength` **without `CharSet = CharSet.Unicode` or explicit `EntryPoint = "GetWindowTextW"`**:

```csharp
// BEFORE (defaulted to ANSI GetWindowTextA!)
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
```

Under .NET `CharSet.Ansi`, `GetWindowTextA` replaces non-ANSI Unicode characters (such as a leading bidi control mark `U+200E`/`U+200F`, icon/emoji glyph, or Uzbek Latin/Cyrillic characters) with literal ASCII `?` (`0x3F`).

## 2. Fixes Applied

- Upgraded ALL `GetWindowText` / `GetWindowTextLength` P/Invoke declarations in:
  - [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs)
  - [`bridge/windows/app-registry.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/app-registry.mjs#L318-L320)
  - [`scripts/dump-telegram-uia.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/dump-telegram-uia.mjs)
  to **`[DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")]`** and **`GetWindowTextLengthW`**.
- Added `inspectCodePoints(raw, 16)` to report the exact Unicode code points (`U+XXXX`) transparently without silently stripping unknown characters.
- Updated `normalizeChatLabel()` to strip **only** explicit known bidi/BOM formatting controls (`U+200E`, `U+200F`, `U+202A–U+202E`, `U+2066–U+2069`, `U+FEFF`) and trailing unread-count suffixes (`(37)`, `– (37)`). A literal unknown `?` is **never** silently stripped!
