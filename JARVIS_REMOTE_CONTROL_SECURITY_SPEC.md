# JARVIS — Remote Smartphone Control Security Specification

**Date:** 2026-12-23  
**Threat Model:** Owner is abroad using a personal smartphone; office PC runs JARVIS behind office NAT/firewall with **zero public inbound ports**.

---

## 1. Zero-Trust Network Topology

```text
[Owner Smartphone (PWA / Optional Telegram)]
        |  HTTPS / WSS (TLS 1.3 + Short-Lived Device JWT / Passkey)
        v
[Authenticated Remote Relay (Minimal Stateless Broker)]
        ^  OUTBOUND WSS ONLY (Office PC dials out — NO inbound port 8787!)
        |  mTLS or Ed25519 Signed Tunnel + E2E Payload Encryption
[Office PC — JARVIS Remote Client (C:\.jarvis\remote\)]
        |  Local IPC (127.0.0.1 / Loopback, strict auth)
        v
[JARVIS Orchestrator -> Risk Policy / Approval Gate -> Local Agent]
```

### Hard Network Invariants
- Local Bridge **`127.0.0.1:8787` is NEVER exposed** to LAN or internet.
- **No port forwarding, no router changes, no UPnP, no firewall inbound rules.**
- Relay **cannot** invent valid commands and **cannot** read E2E-encrypted screenshots/drafts.

---

## 2. Cryptographic Identity, Pairing & Replay Protection

1. **One-Time Device Pairing (Physical Office Presence Required):**
   - Office PC generates an Ed25519 PC identity keypair stored via Windows DPAPI under `C:\Users\VAKSINA\.jarvis\remote\keys\` (never in `.env`, git, or prompts!).
   - Displays a short-lived QR code (expires in **120 seconds**, single-use nonce) containing: relay URL, pairing token, PC public key fingerprint.
   - Smartphone generates its own Ed25519 keypair (or WebAuthn Passkey in PWA), sends public key + device label (`"Owner iPhone"`), owner confirms pairing **physically on the desktop HUD**.
2. **Signed Command Envelope (Every Remote Command):**
   ```json
   {
     "cmdId": "uuid-v4",
     "deviceId": "dev_...",
     "issuedAt": 1798000000000,
     "expiresAt": 1798000060000,
     "nonce": "32-byte-hex",
     "task": { "text": "Antigravity'da VaksinaMed holatini ko'rsat", "intentHint": "ide_status" },
     "signature": "base64-ed25519-signature"
   }
   ```
   - **Verified locally on Office PC before parsing/planning:**
     1. `deviceId` is in active (non-revoked) allowlist.
     2. Signature validates against pinned device public key.
     3. `now >= issuedAt - 5000 && now <= expiresAt` (default TTL **60s**).
     4. `nonce` / `cmdId` has never been seen before (persisted bounded replay cache on `C:\.jarvis\remote\nonces.json`).
3. **Instant Device Revocation:**
   - Single click on desktop HUD (or signed command from a secondary owner device) deletes `deviceId` from allowlist and rotates relay session token immediately.

---

## 3. Remote Approval Flow (Sensitive T2 / T3 Actions)

1. Orchestrator reaches a T2/T3 step (e.g., send Telegram message, write file, elevated PowerShell).
2. Local Bridge **pauses the step**, creates a **single-use approval challenge** (`approvalId`, `actionHash = SHA256(tool + canonicalArgs + targetIdentity)`, `expiresAt = now + 120s`).
3. Sends concise preview + optional thumbnail screenshot to smartphone:
   - Exact tool, target window/app/recipient, exact message/command/diff, risk tier, expiry timer.
4. Owner taps **APPROVE** (signed with device key **binding `actionHash`** — cannot be replayed or swapped onto different arguments!) or **DENY**.
5. **Hard boundary:** T3 elevated PowerShell / UAC still requires manual Windows UAC approval on the physical desktop (or explicit out-of-band remote desktop); JARVIS **never** bypasses UAC.
6. **Fail-closed default:** Any timeout, disconnect, invalid signature, or mismatched `actionHash` → **DENIED** and audited.

---

## 4. Offline Queue, Reconnect & Persistent Startup

- **Outbound Reconnect:** Exponential backoff (`1s → 2s → 5s → 15s → 60s max`) with jitter + heartbeat ping/pong.
- **Offline Command Queue:** Relay holds commands only until their `expiresAt` (short TTL for actions; longer TTL only for read-only `status` checks). **Expired action commands are NEVER executed late** when the PC wakes up!
- **Delivery Status:** `QUEUED → DELIVERED → OBSERVING → AWAITING_APPROVAL → RUNNING → VERIFIED | FAILED | EXPIRED | DENIED`.
- **Persistent Startup (Windows):** Per-user **Scheduled Task / Startup entry** (non-admin!) launching `node scripts/start.mjs` when owner logs into Windows. Combined with Windows session detection: reports `DESKTOP_LOCKED` honestly if `LogonUI` is active.

---

## 5. Mobile Client Options Comparison

| Option | Security | UX | Effort | Recommendation |
|---|---|---|---|---|
| **Mobile PWA (WebAuthn Passkey + E2E Relay)** | **Highest** (hardware-backed biometric signing, custom approval cards, inline screenshots, zero 3rd-party message logging) | Rich, Uzbek-native, voice push-to-talk | Medium | **PRIMARY** |
| **Dedicated Self-Hosted Outbound Relay** (Cloudflare Worker / small Node TLS server) | **High** (minimal stateless forwarder, zero plaintext access if E2E encrypted, free tier available) | Reliable across NAT/abroad | Low–Med | **PRIMARY TRANSPORT** |
| **Telegram Bot (Allowlisted `user_id` only)** | Medium (messages pass Telegram servers; **no sensitive secrets/passwords/T3 auto-exec**) | Instant notifications & quick read-only checks | Low | **OPTIONAL SECONDARY** (alerts + T0/status queries only) |

---

## 6. Explicit Non-Goals (Security Red Lines)

- **NO** opening port 8787 to the public internet.
- **NO** storing Windows passwords, bank creds, or long-lived API keys in prompts, source code, or AI memory.
- **NO** bypassing Windows Lock Screen, UAC, browser logins, or CAPTCHAs.
- **NO** executing arbitrary shell strings sent from mobile or Telegram.
- **NO** auto-approving T3 actions remotely when offline or on ambiguous voice transcripts.
