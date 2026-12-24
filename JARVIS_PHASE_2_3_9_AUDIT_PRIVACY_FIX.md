# JARVIS Phase 2.3.9 — Audit Privacy Fix Report

**Date:** 2026-12-24  
**Severity:** **CRITICAL — FIXED**

## 1. Vulnerability Found in Previous `scripts/dump-telegram-uia.mjs`

The Phase 2.3.8 script exported `rawName` for every element whose length was `<= 60` characters. In Telegram Saved Messages, that included short message texts, attachment filenames, sender labels, and credential-like content. The previous "metadata-only" claim was **incorrect**.

## 2. Immediate Remediation Applied

Updated [`scripts/dump-telegram-uia.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/scripts/dump-telegram-uia.mjs):
- PowerShell collects `Name` **only** when `ControlType == 'ControlType.Button'` (never from `ListItem`, `DataItem`, `Document`, `Text`, or `Hyperlink`).
- Node.js redacts **every** name outside `SAFE_CHROME_LABELS` to `[REDACTED len=N]`.
- Writes to a new file: **`C:\Users\VAKSINA\.jarvis\telegram-uia-audit-redacted.json`**.
- Never dumps the full UIA tree to stdout — prints only compact `{ pid, hwnd, titleCodePoints, paneEvidence, verification }`.
- Never prints private message contents or unverified window titles (`windowTitleRedacted: "[REDACTED]"` when unverified).
- Verified by static security test `Phase 2.3.9C` in `test/phase-239-multisignal-and-privacy.test.mjs`.

## 3. Owner Action Recommended

Delete the old **unredacted** Phase 2.3.8 audit file manually (and never re-upload it):
```powershell
Remove-Item 'C:\Users\VAKSINA\.jarvis\telegram-uia-audit.json' -ErrorAction SilentlyContinue
```
*(We did not read the contents of that old file into context.)*
