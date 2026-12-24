# JARVIS Phase 2.3.9 — Default-Desktop Validation Report

**Date:** 2026-12-24  
**Mode:** **STRICTLY READ-ONLY — NO MESSAGE SENT**

## 1. Status: **READY FOR OWNER `Default`-DESKTOP SWITCH-CHAT CONTROL**

Agent shell runs inside isolated desktop **`exebox-JFLV5WSGUAAISGQPA25BCMWDGR`**, so live UIA reading of your Telegram window was **not** executed here. No message was sent.

## 2. Exact Read-Only Switch-Chat Control Procedure

In your unlocked **`Default` desktop** PowerShell window:

```powershell
Set-Location 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'

# 1. With Избранное (Saved Messages) open -> expect verified=true, state=completed, recipientFound=true
node scripts/verify-telegram-saved-messages.mjs

# 2. Switch manually to an ordinary individual contact -> expect verified=false, state=failed, code=wrong_active_chat
node scripts/verify-telegram-saved-messages.mjs

# 3. Switch back to Избранное -> expect verified=true again + inspect titleCodePoints
node scripts/verify-telegram-saved-messages.mjs

# 4. Optional redacted metadata-only audit dump (zero message content!):
node scripts/dump-telegram-uia.mjs
```

Remove the old unredacted audit file first:
```powershell
Remove-Item 'C:\Users\VAKSINA\.jarvis\telegram-uia-audit.json' -ErrorAction SilentlyContinue
```
